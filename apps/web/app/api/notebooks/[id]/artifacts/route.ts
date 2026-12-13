import { handleApi } from "@web/server/api";
import { readJson } from "@web/server/api-input";
import {
  artifactJsonLimit,
  createArtifactInput,
  createNote,
  queueArtifact,
} from "@web/server/artifacts";
import { notebookId, type NotebookContext } from "@web/server/notebooks";

export function POST(request: Request, context: NotebookContext) {
  return handleApi(
    request,
    "artifacts.create",
    async ({ tenantId, userId }) => {
      const id = await notebookId(context);
      const input = await readJson(
        request,
        createArtifactInput,
        artifactJsonLimit,
      );
      if (input.type === "note")
        return Response.json(
          { artifact: await createNote(tenantId, userId, id, input) },
          { status: 201 },
        );
      return Response.json(
        { artifact: await queueArtifact(tenantId, userId, id, input) },
        { status: 202 },
      );
    },
  );
}
