import { handleApi } from "@web/server/api";
import { readJson } from "@web/server/api-input";
import { chatRequest, streamNotebookChat } from "@web/server/chat";
import { notebookId, type NotebookContext } from "@web/server/notebooks";

export const runtime = "nodejs";

export function POST(request: Request, context: NotebookContext) {
  return handleApi(
    request,
    "notebooks.chat",
    async (session) => {
      const id = await notebookId(context);
      const input = await readJson(request, chatRequest, 2 * 1024 * 1024);
      return streamNotebookChat(session, id, input, request.signal);
    },
    { key: "chat", limit: 20 },
  );
}
