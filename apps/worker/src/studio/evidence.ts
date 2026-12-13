import { countTokens, tokenPrefix } from "@repo/ai/chunker";
import {
  buildContext,
  contextMode,
  type ContextChunk,
  type ContextInput,
  type RoutedContext,
} from "@repo/ai/context-router";
import {
  chapterInstructions,
  studioInstructions,
  type createStudioModels,
} from "@repo/ai/studio-artifacts";
import {
  sourceChunks,
  sources,
  type createTenantDatabase,
  type DbTransaction,
} from "@repo/db";
import type {
  ArtifactOptions,
  GeneratedArtifactType,
} from "@repo/shared/artifact-schemas";
import { AppError } from "@repo/shared/errors";
import type { ArtifactRef } from "@repo/shared/studio-job";
import { and, asc, eq, sql } from "drizzle-orm";

type TenantDb = Pick<ReturnType<typeof createTenantDatabase>, "withTenant">;
type ChapterModel = Pick<ReturnType<typeof createStudioModels>, "chapter">;
interface EvidenceRequest extends ArtifactRef {
  sourceIds: string[];
  type: GeneratedArtifactType;
  options: ArtifactOptions;
  delimiterSecret: string;
  tokenThreshold: number;
}

const pageSize = 128;
const chapterBudget = 12_000;
const overviewBudget = 125_000;

function selectionFilter(
  column: typeof sources.id | typeof sourceChunks.sourceId,
  ids: string[],
) {
  return sql`${column} = ANY(${sql.param(ids)}::uuid[])`;
}

export async function readStudioSources(
  tx: DbTransaction,
  { notebookId, sourceIds }: Pick<EvidenceRequest, "notebookId" | "sourceIds">,
) {
  const selected = await tx
    .select({
      id: sources.id,
      sourceOrdinal: sources.sourceOrdinal,
      contentHash: sources.contentHash,
      title: sources.title,
      tokenCount: sources.tokenCount,
    })
    .from(sources)
    .where(
      and(
        eq(sources.tenantId, tx.tenantId),
        eq(sources.notebookId, notebookId),
        eq(sources.status, "ready"),
        selectionFilter(sources.id, sourceIds),
      ),
    )
    .orderBy(asc(sources.sourceOrdinal))
    .for("share");
  if (!sourceIds.length || selected.length !== sourceIds.length)
    throw new AppError(
      "NOT_FOUND",
      "Selected artifact sources are no longer available.",
      404,
    );
  return selected;
}

async function* readChunks(
  db: TenantDb,
  request: EvidenceRequest,
): AsyncGenerator<ContextChunk> {
  let cursor: Pick<ContextChunk, "sourceId" | "chunkIndex"> | undefined;
  for (;;) {
    const after = cursor
      ? sql`(${sourceChunks.sourceId}, ${sourceChunks.chunkIndex}) > (${cursor.sourceId}::uuid, ${cursor.chunkIndex})`
      : undefined;
    const rows = await db.withTenant(request.tenantId, async (tx) =>
      tx
        .select({
          chunkId: sourceChunks.id,
          sourceId: sourceChunks.sourceId,
          chunkCode: sourceChunks.chunkCode,
          chunkIndex: sourceChunks.chunkIndex,
          content: sourceChunks.content,
          headingPath: sourceChunks.headingPath,
          tokenCount: sourceChunks.tokenCount,
          pageNumber: sourceChunks.pageNumber,
          startChar: sourceChunks.startChar,
          endChar: sourceChunks.endChar,
          timestampStart: sourceChunks.timestampStart,
          bbox: sourceChunks.bbox,
        })
        .from(sourceChunks)
        .where(
          and(
            eq(sourceChunks.tenantId, tx.tenantId),
            eq(sourceChunks.notebookId, request.notebookId),
            selectionFilter(sourceChunks.sourceId, request.sourceIds),
            eq(sourceChunks.quarantined, false),
            after,
          ),
        )
        .orderBy(asc(sourceChunks.sourceId), asc(sourceChunks.chunkIndex))
        .limit(pageSize),
    );
    for (const row of rows) yield row;
    cursor = rows.at(-1);
    if (rows.length < pageSize) return;
  }
}

function contextWeight(chunk: ContextChunk) {
  return chunk.tokenCount + 32;
}

async function* chapters(
  input: AsyncIterable<ContextChunk> | Iterable<ContextChunk>,
  breakOnSource: boolean,
) {
  let current: ContextChunk[] = [];
  let weight = 0;
  for await (const chunk of input) {
    const size = contextWeight(chunk);
    if (
      current.length &&
      (weight + size > chapterBudget ||
        (breakOnSource && current[0]?.sourceId !== chunk.sourceId))
    ) {
      yield current;
      current = [];
      weight = 0;
    }
    current.push(chunk);
    weight += size;
  }
  if (current.length) yield current;
}

function tokens(chunks: readonly ContextChunk[]) {
  return chunks.reduce((sum, chunk) => sum + contextWeight(chunk), 0);
}

async function summarize(
  input: ContextInput,
  group: readonly ContextChunk[],
  model: ChapterModel,
) {
  const byCode = new Map(group.map((chunk) => [chunk.chunkCode, chunk]));
  const selected = new Map<string, ContextChunk>();
  const result = await model.chapter(
    buildContext(input, group, "hybrid_rag", chapterInstructions),
  );
  for (const { code, summary } of result) {
    const known = byCode.get(code);
    if (!known || selected.has(code)) continue;
    const content = tokenPrefix(
      summary,
      Math.min(Math.max(known.tokenCount, 1), 160),
    );
    if (content.trim())
      selected.set(code, {
        ...known,
        content,
        tokenCount: countTokens(content),
      });
  }
  if (!selected.size)
    throw new AppError(
      "GUARDRAIL_BLOCKED",
      "Chapter references could not be verified.",
      422,
    );
  return selected;
}

export async function loadStudioEvidence(
  db: TenantDb,
  request: EvidenceRequest,
  model: ChapterModel,
): Promise<{
  context: RoutedContext;
  exact: ReadonlyMap<string, ContextChunk>;
}> {
  const selected = await db.withTenant(request.tenantId, (tx) =>
    readStudioSources(tx, request),
  );
  const input = {
    notebookId: request.notebookId,
    sources: selected,
    delimiterSecret: request.delimiterSecret,
    strictGrounding: true,
    question: request.options.focusPrompt ?? "",
  };
  const mode = contextMode(selected, request.tokenThreshold);
  const exact = new Map<string, ContextChunk>();
  let synthesis: ContextChunk[] = [];
  if (mode === "context_cache") {
    for await (const chunk of readChunks(db, request))
      exact.set(chunk.chunkCode, chunk);
    synthesis = [...exact.values()];
  } else {
    for await (const group of chapters(readChunks(db, request), true)) {
      const summaries = await summarize(input, group, model);
      synthesis.push(...summaries.values());
      for (const chunk of group)
        if (summaries.has(chunk.chunkCode)) exact.set(chunk.chunkCode, chunk);
    }
    while (tokens(synthesis) > overviewBudget) {
      const reduced: ContextChunk[] = [];
      for await (const group of chapters(synthesis, false))
        reduced.push(...(await summarize(input, group, model)).values());
      if (tokens(reduced) >= tokens(synthesis))
        throw new AppError(
          "GUARDRAIL_BLOCKED",
          "The selected evidence could not be condensed.",
          422,
        );
      synthesis = reduced;
    }
    const retained = new Set(synthesis.map(({ chunkCode }) => chunkCode));
    for (const code of exact.keys())
      if (!retained.has(code)) exact.delete(code);
  }
  if (!synthesis.length)
    throw new AppError(
      "VALIDATION_ERROR",
      "The selected sources have no searchable evidence.",
      422,
    );
  const context = buildContext(input, synthesis, mode, (tag) =>
    studioInstructions(request.type, tag, request.options.length),
  );
  return { context, exact };
}
