import { z } from "zod";
import { deleteArtifactAudioDispatch, studioJobSchema } from "./studio-job.js";

export const INGESTION_QUEUE = "ingestion";

const notebook = z
  .object({ tenantId: z.string().uuid(), notebookId: z.string().uuid() })
  .strict();
const source = notebook.extend({ sourceId: z.string().uuid() });
const uploadETag = z.string().min(1).max(256);

const purgeNotebook = z
  .object({ name: z.literal("purge-notebook"), data: notebook })
  .strict();

const ingestSource = z
  .object({
    name: z.literal("ingest-source"),
    data: source.extend({ uploadETag: uploadETag.optional() }),
  })
  .strict();

export const dispatchSchema = z.discriminatedUnion("name", [
  ingestSource,
  purgeNotebook,
  z.object({ name: z.literal("delete-source"), data: source }).strict(),
  studioJobSchema,
  deleteArtifactAudioDispatch,
]);

export const ingestionJobSchema = z.discriminatedUnion("name", [
  ingestSource,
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
