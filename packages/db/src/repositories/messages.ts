import { and, asc, eq } from "drizzle-orm";
import { messages } from "../schema.js";
import type { DbTransaction } from "../with-tenant.js";
import { requireInserted } from "./require-inserted.js";

type MessageInput = Omit<
  typeof messages.$inferInsert,
  "id" | "tenantId" | "notebookId" | "createdAt"
>;

export const messagesRepo = {
  async append(tx: DbTransaction, notebookId: string, input: MessageInput) {
    return requireInserted(
      await tx
        .insert(messages)
        .values({ ...input, notebookId, tenantId: tx.tenantId })
        .returning(),
    );
  },

  list(tx: DbTransaction, notebookId: string) {
    return tx
      .select()
      .from(messages)
      .where(
        and(
          eq(messages.tenantId, tx.tenantId),
          eq(messages.notebookId, notebookId),
        ),
      )
      .orderBy(asc(messages.createdAt), asc(messages.id));
  },
};
