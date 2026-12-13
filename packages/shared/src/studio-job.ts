import { z } from "zod";
import { artifactOptionsSchema, artifactTitle } from "./artifact-schemas.js";

export const STUDIO_QUEUE = "studio";
export const artifactRefSchema = z
  .object({
    tenantId: z.string().uuid(),
    notebookId: z.string().uuid(),
    artifactId: z.string().uuid(),
  })
  .strict();
export const studioJobSchema = z
  .object({
    name: z.literal("generate-artifact"),
    data: artifactRefSchema.extend({
      options: artifactOptionsSchema,
      title: artifactTitle.optional(),
    }),
  })
  .strict();
export const deleteArtifactAudioDispatch = z
  .object({
    name: z.literal("delete-artifact-audio"),
    data: artifactRefSchema,
  })
  .strict();
export const studioRetry = {
  attempts: 3,
  backoff: { type: "exponential", delay: 2_000 },
};

export type ArtifactRef = z.infer<typeof artifactRefSchema>;
export type StudioJob = z.infer<typeof studioJobSchema>["data"];

export function artifactAudioKey({
  tenantId,
  notebookId,
  artifactId,
}: ArtifactRef) {
  return `audio/${tenantId}/${notebookId}/${artifactId}.mp3`;
}
