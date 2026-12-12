import { AppError } from "@repo/shared/errors";
import { and, asc, eq, sql } from "drizzle-orm";
import { notebooks, sources } from "../schema.js";
import type { DbTransaction } from "../with-tenant.js";
import { requireInserted } from "./require-inserted.js";

type SourceInput = Pick<
  typeof sources.$inferInsert,
  | "type"
  | "title"
  | "originalUrl"
  | "storageKey"
  | "mimeType"
  | "byteSize"
  | "originArtifactId"
>;

type SourcePatch = Partial<
  Pick<
    typeof sources.$inferInsert,
    | "title"
    | "storageKey"
    | "mimeType"
    | "byteSize"
    | "status"
    | "processingStage"
    | "injectionRisk"
    | "pageCount"
    | "durationSeconds"
    | "contentHash"
    | "tokenCount"
    | "extractedMarkdown"
    | "summary"
    | "suggestedQuestions"
    | "errorCode"
    | "errorMessage"
  >
>;

function sourceNotebook(tx: DbTransaction, notebookId: string) {
  return and(
    eq(sources.tenantId, tx.tenantId),
    eq(sources.notebookId, notebookId),
  );
}

export const sourcesRepo = {
  async create(tx: DbTransaction, notebookId: string, input: SourceInput) {
    const [allocation] = await tx
      .update(notebooks)
      .set({
        nextSourceOrdinal: sql`${notebooks.nextSourceOrdinal} + 1`,
        updatedAt: sql`now()`,
      })
      .where(
        and(eq(notebooks.tenantId, tx.tenantId), eq(notebooks.id, notebookId)),
      )
      .returning({ ordinal: sql<number>`${notebooks.nextSourceOrdinal} - 1` });

    if (!allocation)
      throw new AppError("NOT_FOUND", "Notebook not found.", 404);
    return requireInserted(
      await tx
        .insert(sources)
        .values({
          ...input,
          tenantId: tx.tenantId,
          notebookId,
          sourceOrdinal: allocation.ordinal,
        })
        .returning(),
    );
  },

  list(tx: DbTransaction, notebookId: string) {
    return tx
      .select()
      .from(sources)
      .where(sourceNotebook(tx, notebookId))
      .orderBy(asc(sources.sourceOrdinal));
  },

  async findById(tx: DbTransaction, notebookId: string, id: string) {
    const [source] = await tx
      .select()
      .from(sources)
      .where(and(sourceNotebook(tx, notebookId), eq(sources.id, id)));
    return source;
  },

  async update(
    tx: DbTransaction,
    notebookId: string,
    id: string,
    patch: SourcePatch,
  ) {
    const [source] = await tx
      .update(sources)
      .set({
        title: patch.title,
        storageKey: patch.storageKey,
        mimeType: patch.mimeType,
        byteSize: patch.byteSize,
        status: patch.status,
        processingStage: patch.processingStage,
        injectionRisk: patch.injectionRisk,
        pageCount: patch.pageCount,
        durationSeconds: patch.durationSeconds,
        contentHash: patch.contentHash,
        tokenCount: patch.tokenCount,
        extractedMarkdown: patch.extractedMarkdown,
        summary: patch.summary,
        suggestedQuestions: patch.suggestedQuestions,
        errorCode: patch.errorCode,
        errorMessage: patch.errorMessage,
        updatedAt: sql`now()`,
      })
      .where(and(sourceNotebook(tx, notebookId), eq(sources.id, id)))
      .returning();
    return source;
  },

  async remove(tx: DbTransaction, notebookId: string, id: string) {
    const [source] = await tx
      .delete(sources)
      .where(and(sourceNotebook(tx, notebookId), eq(sources.id, id)))
      .returning({ id: sources.id });
    return source;
  },
};
