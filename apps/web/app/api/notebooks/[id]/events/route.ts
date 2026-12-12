import { withTenant } from "@repo/db";
import { handleApi } from "@web/server/api.js";
import { notebookEventStream } from "@web/server/notebook-events.js";
import {
  notebookId,
  requireNotebook,
  type NotebookContext,
} from "@web/server/notebooks.js";

export function GET(request: Request, context: NotebookContext) {
  return handleApi(request, "notebooks.events", async (session) => {
    const id = await notebookId(context);
    await withTenant(session.tenantId, (tx) => requireNotebook(tx, id));
    const stream = await notebookEventStream(request, id, session);
    return new Response(stream, {
      headers: {
        "Content-Type": "text/event-stream; charset=utf-8",
        "Cache-Control": "private, no-store, no-transform",
        "X-Accel-Buffering": "no",
      },
    });
  });
}
