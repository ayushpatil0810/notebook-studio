import {
  contextCaches,
  dispatchRepo,
  notebooks,
  sources,
  sourcesRepo,
  withTenant,
} from "@repo/db";
import { handleApi } from "@web/server/api.js";
import { deliverDispatch, dispatchKey } from "@web/server/dispatch.js";
import {
  lockSource,
  sourceRef,
  type SourceContext,
} from "@web/server/sources.js";
import { and, eq, sql } from "drizzle-orm";

export function DELETE(request: Request, context: SourceContext) {
  return handleApi(request, "sources.delete", async ({ tenantId }) => {
    const ref = await sourceRef(context, tenantId);
    const key = dispatchKey("delete-source", ref.sourceId);
    await withTenant(tenantId, async (tx) => {
      const notebookFilter = and(
        eq(notebooks.id, ref.notebookId),
        eq(notebooks.tenantId, tenantId),
      );
      const [parent] = await tx
        .select({ id: notebooks.id })
        .from(notebooks)
        .where(notebookFilter)
        .for("update");
      if (!parent || !(await lockSource(tx, ref))) return;

      await sourcesRepo.remove(tx, ref.notebookId, ref.sourceId);
      await tx
        .delete(contextCaches)
        .where(
          and(
            eq(contextCaches.tenantId, tenantId),
            eq(contextCaches.notebookId, ref.notebookId),
          ),
        );
      await tx
        .update(notebooks)
        .set({
          totalTokens: sql`(SELECT coalesce(sum(${sources.tokenCount}), 0) FROM ${sources}
          WHERE ${sources.tenantId} = ${tenantId} AND ${sources.notebookId} = ${ref.notebookId}
            AND ${sources.status} = 'ready')`,
          updatedAt: sql`now()`,
        })
        .where(notebookFilter);
      await dispatchRepo.record(tx, key, { name: "delete-source", data: ref });
    });
    await deliverDispatch(tenantId, ref.notebookId, key);
    return new Response(null, { status: 204 });
  });
}
