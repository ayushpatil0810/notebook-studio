import { z } from "zod";

export const INGESTION_QUEUE = "ingestion";

const notebook = z
  .object({ tenantId: z.string().uuid(), notebookId: z.string().uuid() })
  .strict();
const source = notebook.extend({ sourceId: z.string().uuid() });

export const dispatchSchema = z.discriminatedUnion("name", [
  z
    .object({
      name: z.literal("ingest-source"),
      data: source.extend({ uploadETag: z.string().min(1).max(256) }),
    })
    .strict(),
  z.object({ name: z.literal("purge-notebook"), data: notebook }).strict(),
  z.object({ name: z.literal("delete-source"), data: source }).strict(),
]);

export type NotebookDispatch = z.infer<typeof dispatchSchema>;
export type SourceObject = z.infer<typeof source>;

export function sourceObjectKey(
  stage: "quarantine" | "verified",
  { tenantId, notebookId, sourceId }: SourceObject,
) {
  return `${stage}/${tenantId}/${notebookId}/${sourceId}`;
}
