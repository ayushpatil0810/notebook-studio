import { handleApi } from "@web/server/api";
import { readJson } from "@web/server/api-input";
import {
  artifactJsonLimit,
  artifactRef,
  editNote,
  editNoteInput,
  removeArtifact,
  type ArtifactContext,
} from "@web/server/artifacts";

export function PATCH(request: Request, context: ArtifactContext) {
  return handleApi(request, "artifacts.update", async ({ tenantId }) => {
    const { notebookId, artifactId } = await artifactRef(context);
    const input = await readJson(request, editNoteInput, artifactJsonLimit);
    return Response.json({
      artifact: await editNote(tenantId, notebookId, artifactId, input),
    });
  });
}

export function DELETE(request: Request, context: ArtifactContext) {
  return handleApi(request, "artifacts.delete", async ({ tenantId }) => {
    const { notebookId, artifactId } = await artifactRef(context);
    await removeArtifact(tenantId, notebookId, artifactId);
    return new Response(null, { status: 204 });
  });
}
