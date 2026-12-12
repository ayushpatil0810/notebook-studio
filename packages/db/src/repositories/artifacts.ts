import { and, asc, eq, sql } from "drizzle-orm";
import { artifacts } from "../schema.js";
import type { DbTransaction } from "../with-tenant.js";
import { requireInserted } from "./require-inserted.js";

type ArtifactInput = Pick<
  typeof artifacts.$inferInsert,
  | "userId"
  | "type"
  | "title"
  | "sourceSnapshotIds"
  | "promptVersion"
  | "payload"
>;
type ArtifactPatch = Partial<
  Pick<
    typeof artifacts.$inferInsert,
    | "title"
    | "status"
    | "payload"
    | "audioKey"
    | "audioDurationSeconds"
    | "errorMessage"
  >
>;

function artifactNotebook(tx: DbTransaction, notebookId: string) {
  return and(
    eq(artifacts.tenantId, tx.tenantId),
    eq(artifacts.notebookId, notebookId),
  );
}

export const artifactsRepo = {
  async create(tx: DbTransaction, notebookId: string, input: ArtifactInput) {
    return requireInserted(
      await tx
        .insert(artifacts)
        .values({ ...input, notebookId, tenantId: tx.tenantId })
        .returning(),
    );
  },

  list(tx: DbTransaction, notebookId: string) {
    return tx
      .select()
      .from(artifacts)
      .where(artifactNotebook(tx, notebookId))
      .orderBy(asc(artifacts.createdAt), asc(artifacts.id));
  },

  async findById(tx: DbTransaction, notebookId: string, id: string) {
    const [artifact] = await tx
      .select()
      .from(artifacts)
      .where(and(artifactNotebook(tx, notebookId), eq(artifacts.id, id)));
    return artifact;
  },

  async update(
    tx: DbTransaction,
    notebookId: string,
    id: string,
    patch: ArtifactPatch,
  ) {
    const [artifact] = await tx
      .update(artifacts)
      .set({
        title: patch.title,
        status: patch.status,
        payload: patch.payload,
        audioKey: patch.audioKey,
        audioDurationSeconds: patch.audioDurationSeconds,
        errorMessage: patch.errorMessage,
        updatedAt: sql`now()`,
      })
      .where(and(artifactNotebook(tx, notebookId), eq(artifacts.id, id)))
      .returning();
    return artifact;
  },

  async remove(tx: DbTransaction, notebookId: string, id: string) {
    const [artifact] = await tx
      .delete(artifacts)
      .where(and(artifactNotebook(tx, notebookId), eq(artifacts.id, id)))
      .returning({ id: artifacts.id });
    return artifact;
  },
};
