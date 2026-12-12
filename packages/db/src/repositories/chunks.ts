import { AppError } from "@repo/shared/errors";
import { and, asc, eq } from "drizzle-orm";
import { sourceChunks, sources } from "../schema.js";
import type { DbTransaction } from "../with-tenant.js";

type ChunkInput = Omit<
  typeof sourceChunks.$inferInsert,
  | "id"
  | "tenantId"
  | "notebookId"
  | "sourceId"
  | "chunkIndex"
  | "chunkCode"
  | "fts"
>;
const CHUNK_INSERT_BATCH_SIZE = 500;

function chunkSource(tx: DbTransaction, notebookId: string, sourceId: string) {
  return and(
    eq(sourceChunks.tenantId, tx.tenantId),
    eq(sourceChunks.notebookId, notebookId),
    eq(sourceChunks.sourceId, sourceId),
  );
}

export const chunksRepo = {
  list(tx: DbTransaction, notebookId: string, sourceId: string) {
    return tx
      .select()
      .from(sourceChunks)
      .where(chunkSource(tx, notebookId, sourceId))
      .orderBy(asc(sourceChunks.chunkIndex));
  },

  async replace(
    tx: DbTransaction,
    notebookId: string,
    sourceId: string,
    chunks: readonly ChunkInput[],
  ) {
    const [source] = await tx
      .select({ ordinal: sources.sourceOrdinal })
      .from(sources)
      .where(
        and(
          eq(sources.tenantId, tx.tenantId),
          eq(sources.notebookId, notebookId),
          eq(sources.id, sourceId),
        ),
      )
      .for("update");
    if (!source) throw new AppError("NOT_FOUND", "Source not found.", 404);

    await tx.delete(sourceChunks).where(chunkSource(tx, notebookId, sourceId));
    for (
      let offset = 0;
      offset < chunks.length;
      offset += CHUNK_INSERT_BATCH_SIZE
    ) {
      const batch = chunks.slice(offset, offset + CHUNK_INSERT_BATCH_SIZE);
      await tx.insert(sourceChunks).values(
        batch.map((chunk, index) => ({
          ...chunk,
          tenantId: tx.tenantId,
          notebookId,
          sourceId,
          chunkIndex: offset + index,
          chunkCode: `S${source.ordinal}-C${offset + index + 1}`,
        })),
      );
    }
    return chunks.length;
  },
};
