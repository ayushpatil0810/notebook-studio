import { and, asc, eq, sql } from "drizzle-orm";
import { notebooks } from "../schema.js";
import type { DbTransaction } from "../with-tenant.js";
import { requireInserted } from "./require-inserted.js";

type NotebookInput = Pick<
  typeof notebooks.$inferInsert,
  "userId" | "title" | "description"
>;
type NotebookPatch = Partial<Pick<NotebookInput, "title" | "description">>;

function notebookKey(tx: DbTransaction, id: string) {
  return and(eq(notebooks.tenantId, tx.tenantId), eq(notebooks.id, id));
}

export const notebooksRepo = {
  async create(tx: DbTransaction, input: NotebookInput) {
    return requireInserted(
      await tx
        .insert(notebooks)
        .values({ ...input, tenantId: tx.tenantId })
        .returning(),
    );
  },

  list(tx: DbTransaction, userId: string) {
    return tx
      .select()
      .from(notebooks)
      .where(
        and(eq(notebooks.tenantId, tx.tenantId), eq(notebooks.userId, userId)),
      )
      .orderBy(asc(notebooks.createdAt), asc(notebooks.id));
  },

  async findById(tx: DbTransaction, id: string) {
    const [notebook] = await tx
      .select()
      .from(notebooks)
      .where(notebookKey(tx, id));
    return notebook;
  },

  async update(
    tx: DbTransaction,
    id: string,
    { title, description }: NotebookPatch,
  ) {
    const [notebook] = await tx
      .update(notebooks)
      .set({ title, description, updatedAt: sql`now()` })
      .where(notebookKey(tx, id))
      .returning();
    return notebook;
  },

  async remove(tx: DbTransaction, id: string) {
    const [notebook] = await tx
      .delete(notebooks)
      .where(notebookKey(tx, id))
      .returning({ id: notebooks.id });
    return notebook;
  },
};
