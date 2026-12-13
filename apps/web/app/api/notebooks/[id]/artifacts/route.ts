import { handleApi } from "@web/server/api";
import { readJson } from "@web/server/api-input";
import {
  artifactJsonLimit,
  createNote,
  createNoteInput,
} from "@web/server/artifacts";
import { notebookId, type NotebookContext } from "@web/server/notebooks";

export function POST(request: Request, context: NotebookContext) {
  return handleApi(
    request,
    "artifacts.create",
    async ({ tenantId, userId }) => {
      const id = await notebookId(context);
      const input = await readJson(request, createNoteInput, artifactJsonLimit);
      const artifact = await createNote(tenantId, userId, id, input);
      return Response.json({ artifact }, { status: 201 });
    },
  );
}
