import { handleApi } from "@web/server/api";
import {
  artifactAudioUrl,
  artifactRef,
  type ArtifactContext,
} from "@web/server/artifacts";

export function GET(request: Request, context: ArtifactContext) {
  return handleApi(request, "artifacts.audioUrl", async ({ tenantId }) => {
    const { notebookId, artifactId } = await artifactRef(context);
    return Response.json(
      await artifactAudioUrl(tenantId, notebookId, artifactId),
    );
  });
}
