import { handleApi } from "@web/server/api";
import { readJson } from "@web/server/api-input";
import {
  artifactRef,
  emptyArtifactInput,
  promoteNote,
  type ArtifactContext,
} from "@web/server/artifacts";

export function POST(request: Request, context: ArtifactContext) {
  return handleApi(request, "artifacts.promote", async ({ tenantId }) => {
    const { notebookId, artifactId } = await artifactRef(context);
    await readJson(request, emptyArtifactInput);
    return Response.json(await promoteNote(tenantId, notebookId, artifactId), {
      status: 202,
    });
  });
}
