import { AppError } from "@repo/shared/errors";
import { dispatchSchema, type NotebookDispatch } from "@repo/shared/ingestion";
import { and, eq, isNull, sql } from "drizzle-orm";
import { notebookDispatches } from "../schema.js";
import type { DbTransaction } from "../with-tenant.js";

function keyInTenant(tx: DbTransaction, key: string) {
  return and(
    eq(notebookDispatches.tenantId, tx.tenantId),
    eq(notebookDispatches.key, key),
  );
}

export const dispatchRepo = {
  async get(tx: DbTransaction, key: string) {
    const [entry] = await tx
      .select()
      .from(notebookDispatches)
      .where(keyInTenant(tx, key));
    return entry;
  },

  async record(tx: DbTransaction, key: string, job: NotebookDispatch) {
    const payload = dispatchSchema.parse(job);
    if (payload.data.tenantId !== tx.tenantId) {
      throw new AppError(
        "FORBIDDEN",
        "Dispatch workspace does not match the transaction.",
        403,
      );
    }
    await tx
      .insert(notebookDispatches)
      .values({ tenantId: tx.tenantId, key, payload })
      .onConflictDoNothing();
  },

  async complete(tx: DbTransaction, key: string) {
    await tx
      .update(notebookDispatches)
      .set({ completedAt: sql`now()` })
      .where(and(keyInTenant(tx, key), isNull(notebookDispatches.completedAt)));
  },
};

export async function workspaceTokenQuota(tx: DbTransaction) {
  const [row] = await tx.execute<{ quota: number | null }>(
    sql`SELECT public.current_workspace_token_quota() AS quota`,
  );
  if (row?.quota == null)
    throw new AppError("NOT_FOUND", "Workspace not found.", 404);
  return row.quota;
}
