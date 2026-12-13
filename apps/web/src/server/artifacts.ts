import {
  artifacts,
  artifactsRepo,
  dispatchRepo,
  messages,
  notebooks,
  sources,
  sourcesRepo,
  withTenant,
  type DbTransaction,
} from "@repo/db";
import {
  artifactPayloadSchemas,
  artifactPromptVersions,
  artifactLength,
  artifactTitle,
  generatedArtifactType,
  noteArtifactSchema,
  noteMarkdown,
} from "@repo/shared/artifact-schemas";
import { AppError } from "@repo/shared/errors";
import { artifactAudioKey } from "@repo/shared/studio-job";
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { parseInput } from "./api-input";
import { deliverDispatch, dispatchKey } from "./dispatch";
import { requireNotebook, routeUuid } from "./notebooks";
import { requireSourceQuota } from "./sources";
import { objectStorage } from "./storage";

export type ArtifactContext = {
  params: Promise<{ id: string; artifactId: string }>;
};
export const artifactJsonLimit = 500_000 * 6 + 16_384;
const inputUuid = routeUuid;
const requestTitle = z
  .string()
  .trim()
  .refine((value) => artifactTitle.safeParse(value).success);
const requestMarkdown = z
  .string()
  .refine((value) => noteMarkdown.safeParse(value).success);
export const activeSources = z
  .array(inputUuid)
  .max(300)
  .transform((ids) => [...new Set(ids)]);
const noteInput = z
  .object({
    markdown: requestMarkdown.optional(),
    sourceMessageId: inputUuid.optional(),
  })
  .strict();
export const createNoteInput = z
  .object({
    type: z.literal("note"),
    activeSourceIds: activeSources.default([]),
    title: requestTitle.optional(),
    sourceMessageId: inputUuid.optional(),
    payload: noteInput.optional(),
  })
  .strict()
  .refine(
    (input) =>
      !input.sourceMessageId ||
      !input.payload?.sourceMessageId ||
      input.sourceMessageId === input.payload.sourceMessageId,
  );
export const editNoteInput = z
  .object({
    title: requestTitle.optional(),
    payload: z.object({ markdown: requestMarkdown }).strict().optional(),
  })
  .strict()
  .refine(({ title, payload }) => title !== undefined || payload !== undefined);
export const emptyArtifactInput = z.object({}).strict();
const createGeneratedInput = z
  .object({
    type: z.enum(generatedArtifactType.options),
    activeSourceIds: activeSources.refine((ids) => ids.length > 0),
    title: requestTitle.optional(),
    options: z
      .object({
        length: z.enum(artifactLength.options).optional(),
        focusPrompt: z.string().trim().min(1).max(2_000).optional(),
      })
      .strict()
      .default({}),
  })
  .strict();
export const createArtifactInput = z.union([
  createNoteInput,
  createGeneratedInput,
]);

const generatedTitles = {
  study_guide: "Study guide",
  timeline: "Timeline",
  faq: "FAQ",
  mind_map: "Mind map",
  audio_overview: "Audio overview",
} as const;

export async function artifactRef({ params }: ArtifactContext) {
  const { id, artifactId } = await params;
  return {
    notebookId: parseInput(routeUuid, id),
    artifactId: parseInput(routeUuid, artifactId),
  };
}

export function publicArtifact(row: typeof artifacts.$inferSelect) {
  const {
    id,
    type,
    title,
    status,
    sourceSnapshotIds,
    promptVersion,
    audioDurationSeconds,
    errorMessage,
    createdAt,
    updatedAt,
  } = row;
  const parsed =
    status === "ready"
      ? artifactPayloadSchemas[type].safeParse(row.payload)
      : undefined;
  return {
    id,
    type,
    title,
    status,
    sourceSnapshotIds,
    promptVersion,
    payload: parsed?.success ? parsed.data : null,
    audioDurationSeconds: status === "ready" ? audioDurationSeconds : null,
    errorMessage,
    createdAt,
    updatedAt,
  };
}

export async function requireSelectedSources(
  tx: DbTransaction,
  notebookId: string,
  ids: readonly string[],
) {
  if (!ids.length) return;
  const selected = await tx
    .select({ id: sources.id })
    .from(sources)
    .where(
      and(
        eq(sources.tenantId, tx.tenantId),
        eq(sources.notebookId, notebookId),
        eq(sources.status, "ready"),
        sql`${sources.id} = ANY(${sql.param(ids)}::uuid[])`,
      ),
    )
    .for("share");
  if (selected.length !== ids.length)
    throw new AppError(
      "NOT_FOUND",
      "Some selected sources are unavailable.",
      404,
    );
}

async function lockArtifact(
  tx: DbTransaction,
  notebookId: string,
  artifactId: string,
) {
  const [row] = await tx
    .select()
    .from(artifacts)
    .where(
      and(
        eq(artifacts.tenantId, tx.tenantId),
        eq(artifacts.notebookId, notebookId),
        eq(artifacts.id, artifactId),
      ),
    )
    .for("update");
  if (!row) throw new AppError("NOT_FOUND", "Artifact not found.", 404);
  return row;
}

function readNote(row: typeof artifacts.$inferSelect) {
  if (row.type !== "note" || row.status !== "ready")
    throw new AppError(
      "VALIDATION_ERROR",
      "This operation requires a ready note.",
      409,
    );
  const parsed = noteArtifactSchema.safeParse(row.payload);
  if (!parsed.success)
    throw new AppError("VALIDATION_ERROR", "The saved note is invalid.", 409);
  return parsed.data;
}

export function createNote(
  tenantId: string,
  userId: string,
  notebookId: string,
  input: z.infer<typeof createNoteInput>,
) {
  return withTenant(tenantId, async (tx) => {
    await requireNotebook(tx, notebookId);
    const sourceMessageId =
      input.sourceMessageId ?? input.payload?.sourceMessageId;
    let sourceSnapshotIds = input.activeSourceIds;
    let payload: ReturnType<typeof noteArtifactSchema.parse> = {
      markdown: input.payload?.markdown ?? "",
    };
    if (sourceMessageId) {
      const [message] = await tx
        .select()
        .from(messages)
        .where(
          and(
            eq(messages.tenantId, tx.tenantId),
            eq(messages.notebookId, notebookId),
            eq(messages.id, sourceMessageId),
            eq(messages.role, "assistant"),
          ),
        );
      if (!message)
        throw new AppError("NOT_FOUND", "Assistant message not found.", 404);
      sourceSnapshotIds = message.activeSourceIds;
      payload = noteArtifactSchema.parse({
        markdown: message.content,
        sourceMessageId,
        citations: message.citations,
      });
    } else {
      await requireSelectedSources(tx, notebookId, sourceSnapshotIds);
    }
    const [row] = await tx
      .insert(artifacts)
      .values({
        tenantId,
        userId,
        notebookId,
        type: "note",
        title: input.title ?? "Untitled note",
        sourceSnapshotIds,
        promptVersion: artifactPromptVersions.note,
        status: "ready",
        payload,
      })
      .returning();
    if (!row)
      throw new AppError("INTERNAL_ERROR", "The note could not be saved.");
    return publicArtifact(row);
  });
}

export function editNote(
  tenantId: string,
  notebookId: string,
  artifactId: string,
  input: z.infer<typeof editNoteInput>,
) {
  return withTenant(tenantId, async (tx) => {
    const payload = readNote(await lockArtifact(tx, notebookId, artifactId));
    if (input.payload) {
      payload.markdown = input.payload.markdown;
      if (payload.citations)
        payload.citations = payload.citations.filter(({ chunkCode }) =>
          payload.markdown.includes(`[${chunkCode}]`),
        );
    }
    const row = await artifactsRepo.update(tx, notebookId, artifactId, {
      ...(input.title === undefined ? {} : { title: input.title }),
      payload,
    });
    if (!row) throw new AppError("NOT_FOUND", "Artifact not found.", 404);
    return publicArtifact(row);
  });
}

export async function promoteNote(
  tenantId: string,
  notebookId: string,
  artifactId: string,
) {
  const { source, key } = await withTenant(tenantId, async (tx) => {
    const [notebook] = await tx
      .select({ id: notebooks.id })
      .from(notebooks)
      .where(
        and(eq(notebooks.tenantId, tx.tenantId), eq(notebooks.id, notebookId)),
      )
      .for("update");
    if (!notebook) throw new AppError("NOT_FOUND", "Notebook not found.", 404);
    const note = await lockArtifact(tx, notebookId, artifactId);
    const { markdown } = readNote(note);
    const [existing] = await tx
      .select({ id: sources.id, status: sources.status })
      .from(sources)
      .where(
        and(
          eq(sources.tenantId, tx.tenantId),
          eq(sources.notebookId, notebookId),
          eq(sources.type, "note"),
          eq(sources.originArtifactId, artifactId),
        ),
      )
      .orderBy(sources.sourceOrdinal)
      .limit(1);
    if (existing)
      return {
        source: existing,
        key: dispatchKey("ingest-source", existing.id),
      };
    if (!markdown.trim())
      throw new AppError(
        "VALIDATION_ERROR",
        "Write something in the note before promoting it.",
        400,
      );
    await requireSourceQuota(tx);
    const { id } = await sourcesRepo.create(tx, notebookId, {
      type: "note",
      title: note.title,
      originArtifactId: artifactId,
    });
    await sourcesRepo.update(tx, notebookId, id, {
      status: "queued",
      extractedMarkdown: markdown,
    });
    const key = dispatchKey("ingest-source", id);
    await dispatchRepo.record(tx, key, {
      name: "ingest-source",
      data: { tenantId, notebookId, sourceId: id },
    });
    return { source: { id, status: "queued" as const }, key };
  });
  if (source.status === "queued")
    await deliverDispatch(tenantId, notebookId, key);
  return { sourceId: source.id, status: source.status };
}

export async function queueArtifact(
  tenantId: string,
  userId: string,
  notebookId: string,
  input: z.infer<typeof createGeneratedInput>,
) {
  const { artifact, key } = await withTenant(tenantId, async (tx) => {
    await requireNotebook(tx, notebookId);
    await requireSelectedSources(tx, notebookId, input.activeSourceIds);
    await requireSourceQuota(tx);
    const row = await artifactsRepo.create(tx, notebookId, {
      userId,
      title: input.title ?? generatedTitles[input.type],
      type: input.type,
      sourceSnapshotIds: input.activeSourceIds,
      promptVersion: artifactPromptVersions[input.type],
    });
    const key = dispatchKey("generate-artifact", row.id);
    await dispatchRepo.record(tx, key, {
      name: "generate-artifact",
      data: {
        tenantId,
        notebookId,
        artifactId: row.id,
        options: input.options,
        ...(input.title === undefined ? {} : { title: input.title }),
      },
    });
    return { artifact: publicArtifact(row), key };
  });
  await deliverDispatch(tenantId, notebookId, key);
  return artifact;
}

export async function removeArtifact(
  tenantId: string,
  notebookId: string,
  artifactId: string,
) {
  const key = dispatchKey("delete-artifact-audio", artifactId);
  const cleanup = await withTenant(tenantId, async (tx) => {
    const [row] = await tx
      .delete(artifacts)
      .where(
        and(
          eq(artifacts.tenantId, tx.tenantId),
          eq(artifacts.notebookId, notebookId),
          eq(artifacts.id, artifactId),
        ),
      )
      .returning({ type: artifacts.type });
    if (row?.type === "audio_overview") {
      await dispatchRepo.record(tx, key, {
        name: "delete-artifact-audio",
        data: { tenantId, notebookId, artifactId },
      });
      return true;
    }
    return !row && (await dispatchRepo.get(tx, key)) !== undefined;
  });
  if (cleanup) await deliverDispatch(tenantId, notebookId, key);
}

export async function artifactAudioUrl(
  tenantId: string,
  notebookId: string,
  artifactId: string,
) {
  const ref = { tenantId, notebookId, artifactId };
  const row = await withTenant(tenantId, (tx) =>
    artifactsRepo.findById(tx, notebookId, artifactId),
  );
  if (
    row?.type !== "audio_overview" ||
    row.status !== "ready" ||
    row.audioKey !== artifactAudioKey(ref)
  )
    throw new AppError("NOT_FOUND", "Audio overview is unavailable.", 404);
  return objectStorage().presignArtifactAudio(ref);
}
