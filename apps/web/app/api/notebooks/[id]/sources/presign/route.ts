import {
  sourcesRepo,
  usageRepo,
  withTenant,
  workspaceTokenQuota,
} from "@repo/db";
import { AppError } from "@repo/shared/errors";
import { sourceObjectKey } from "@repo/shared/ingestion";
import { handleApi } from "@web/server/api.js";
import { readJson } from "@web/server/api-input.js";
import {
  notebookId,
  requireNotebook,
  type NotebookContext,
} from "@web/server/notebooks.js";
import { objectStorage } from "@web/server/storage.js";
import { z } from "zod";

const uploadType = z.enum(["pdf", "docx", "audio", "markdown"]);
const MAX_AUDIO_BYTES = 200 * 1024 * 1024;
const MAX_DOCUMENT_BYTES = 50 * 1024 * 1024;
const extensions = {
  pdf: [".pdf"],
  docx: [".docx"],
  audio: [".mp3", ".wav", ".m4a", ".ogg"],
  markdown: [".md", ".markdown", ".txt"],
};
const metadata = z.object({
  filename: z
    .string()
    .trim()
    .min(1)
    .max(255)
    .regex(/^[^/\\\p{Cc}]+$/u),
  byteSize: z.number().int().positive().max(MAX_AUDIO_BYTES),
});
const uploadRequest = z
  .union([
    metadata.extend({ type: uploadType }).strict(),
    metadata
      .extend({ declaredType: uploadType })
      .strict()
      .transform(({ declaredType, ...input }) => ({
        ...input,
        type: declaredType,
      })),
  ])
  .superRefine(({ filename, byteSize, type }, context) => {
    if (
      !extensions[type].some((extension) =>
        filename.toLowerCase().endsWith(extension),
      )
    ) {
      context.addIssue({
        code: "custom",
        path: ["filename"],
        message: "File extension does not match the upload type.",
      });
    }
    if (type !== "audio" && byteSize > MAX_DOCUMENT_BYTES) {
      context.addIssue({
        code: "custom",
        path: ["byteSize"],
        message: "Document upload exceeds the size limit.",
      });
    }
  });

export function POST(request: Request, context: NotebookContext) {
  return handleApi(request, "sources.presign", async ({ tenantId }) => {
    const id = await notebookId(context);
    const input = await readJson(request, uploadRequest);
    const response = await withTenant(tenantId, async (tx) => {
      await requireNotebook(tx, id);
      const quota = await workspaceTokenQuota(tx);
      const now = new Date();
      const usage = await usageRepo.totalsSince(
        tx,
        new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
      );
      const used = usage.inputTokens + usage.outputTokens;
      if (used >= BigInt(quota)) {
        throw new AppError(
          "QUOTA_EXCEEDED",
          "Monthly token quota reached for your workspace.",
          429,
          {
            limit: quota,
            used: Number(used),
          },
        );
      }

      const source = await sourcesRepo.create(tx, id, {
        type: input.type,
        title: input.filename,
        byteSize: input.byteSize,
      });
      const ref = { tenantId, notebookId: id, sourceId: source.id };
      await sourcesRepo.update(tx, id, source.id, {
        storageKey: sourceObjectKey("quarantine", ref),
      });
      const { url, expiresAt } = await objectStorage().presignQuarantineUpload(
        ref,
        input.byteSize,
      );
      return { sourceId: source.id, uploadUrl: url, expiresAt };
    });
    return Response.json(response, { status: 201 });
  });
}
