import { messages, withTenant } from "@repo/db";
import { handleApi } from "@web/server/api";
import { parseInput } from "@web/server/api-input";
import {
  notebookId,
  requireNotebook,
  type NotebookContext,
} from "@web/server/notebooks";
import { and, asc, desc, eq } from "drizzle-orm";
import { z } from "zod";

const pageSize = 30;
const pageNumber = z.coerce.number().int().min(1).max(10_000);

export function GET(request: Request, context: NotebookContext) {
  return handleApi(request, "notebooks.messages", async ({ tenantId }) => {
    const id = await notebookId(context);
    const page = parseInput(
      pageNumber,
      new URL(request.url).searchParams.get("page") ?? "1",
    );
    const rows = await withTenant(tenantId, async (tx) => {
      await requireNotebook(tx, id);
      return tx
        .select({
          id: messages.id,
          role: messages.role,
          content: messages.content,
          citations: messages.citations,
          createdAt: messages.createdAt,
        })
        .from(messages)
        .where(
          and(eq(messages.tenantId, tx.tenantId), eq(messages.notebookId, id)),
        )
        .orderBy(
          desc(messages.createdAt),
          asc(messages.role),
          desc(messages.id),
        )
        .limit(pageSize + 1)
        .offset((page - 1) * pageSize);
    });
    return Response.json({
      messages: rows.slice(0, pageSize).reverse(),
      nextPage: rows.length > pageSize ? page + 1 : null,
    });
  });
}
