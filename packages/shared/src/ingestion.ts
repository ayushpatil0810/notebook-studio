import { z } from "zod";

export const INGESTION_QUEUE = "ingestion";

const notebook = z
  .object({ tenantId: z.string().uuid(), notebookId: z.string().uuid() })
  .strict();
const source = notebook.extend({ sourceId: z.string().uuid() });
const uploadETag = z.string().min(1).max(256);

const purgeNotebook = z
  .object({ name: z.literal("purge-notebook"), data: notebook })
  .strict();

export const dispatchSchema = z.discriminatedUnion("name", [
  z
    .object({
      name: z.literal("ingest-source"),
      data: source.extend({ uploadETag }),
    })
    .strict(),
  purgeNotebook,
  z.object({ name: z.literal("delete-source"), data: source }).strict(),
]);

export const ingestionJobSchema = z.discriminatedUnion("name", [
  z
    .object({
      name: z.literal("ingest-source"),
      data: source.extend({
        uploadETag: uploadETag.optional(),
      }),
    })
    .strict(),
  z.object({ name: z.literal("summarize-source"), data: source }).strict(),
  purgeNotebook,
]);

export const ingestionRetry = {
  attempts: 3,
  backoff: { type: "exponential", delay: 1_000 },
};

export type NotebookDispatch = z.infer<typeof dispatchSchema>;
export type SourceObject = z.infer<typeof source>;

export function sourceObjectKey(
  stage: "quarantine" | "verified",
  { tenantId, notebookId, sourceId }: SourceObject,
) {
  return `${stage}/${tenantId}/${notebookId}/${sourceId}`;
}
