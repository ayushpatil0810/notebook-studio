import {
  contextMode,
  type ContextChunk,
  type ContextSource,
} from "@repo/ai/context-router";
import {
  hybridSearchChunks,
  messages,
  sourceChunks,
  sources,
  usageRepo,
  workspaceTokenQuota,
  withTenant,
  type DbTransaction,
} from "@repo/db";
import { AppError } from "@repo/shared/errors";
import { and, asc, desc, eq, or, sql, type SQL } from "drizzle-orm";
import { requireNotebook } from "./notebooks";

interface ChatScope {
  tenantId: string;
  notebookId: string;
  activeSourceIds: string[];
}

function selectedSourcePredicate(
  column: typeof sources.id | typeof sourceChunks.sourceId,
  ids: string[],
) {
  return sql`${column} = ANY(${sql.param(ids)}::uuid[])`;
}

async function selectedSources(tx: DbTransaction, scope: ChatScope) {
  const selected = await tx
    .select({
      id: sources.id,
      sourceOrdinal: sources.sourceOrdinal,
      title: sources.title,
      tokenCount: sources.tokenCount,
      contentHash: sources.contentHash,
    })
    .from(sources)
    .where(
      and(
        eq(sources.tenantId, tx.tenantId),
        eq(sources.notebookId, scope.notebookId),
        eq(sources.status, "ready"),
        selectedSourcePredicate(sources.id, scope.activeSourceIds),
      ),
    )
    .orderBy(asc(sources.sourceOrdinal))
    .for("share");
  if (selected.length !== scope.activeSourceIds.length)
    throw new AppError(
      "NOT_FOUND",
      "Some selected sources are unavailable.",
      404,
    );
  return selected;
}

function readChunks(tx: DbTransaction, scope: ChatScope, filter?: SQL) {
  return tx
    .select({
      chunkId: sourceChunks.id,
      sourceId: sourceChunks.sourceId,
      chunkCode: sourceChunks.chunkCode,
      chunkIndex: sourceChunks.chunkIndex,
      content: sourceChunks.content,
      headingPath: sourceChunks.headingPath,
      tokenCount: sourceChunks.tokenCount,
      pageNumber: sourceChunks.pageNumber,
      startChar: sourceChunks.startChar,
      endChar: sourceChunks.endChar,
      timestampStart: sourceChunks.timestampStart,
      bbox: sourceChunks.bbox,
    })
    .from(sourceChunks)
    .where(
      and(
        eq(sourceChunks.tenantId, tx.tenantId),
        eq(sourceChunks.notebookId, scope.notebookId),
        selectedSourcePredicate(sourceChunks.sourceId, scope.activeSourceIds),
        eq(sourceChunks.quarantined, false),
        filter,
      ),
    );
}

export function loadChatSelection(scope: ChatScope, threshold: number) {
  return withTenant(scope.tenantId, async (tx) => {
    await requireNotebook(tx, scope.notebookId);
    const now = new Date();
    const month = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1),
    );
    const quota = await workspaceTokenQuota(tx);
    const usage = await usageRepo.totalsSince(tx, month);
    if (usage.inputTokens + usage.outputTokens >= BigInt(quota))
      throw new AppError(
        "QUOTA_EXCEEDED",
        "The workspace token quota has been reached.",
        429,
      );
    const selected = await selectedSources(tx, scope);
    const history = await tx
      .select({ role: messages.role, content: messages.content })
      .from(messages)
      .where(
        and(
          eq(messages.tenantId, tx.tenantId),
          eq(messages.notebookId, scope.notebookId),
          sql`${messages.activeSourceIds} <@ ${sql.param(scope.activeSourceIds)}::uuid[]`,
        ),
      )
      .orderBy(desc(messages.createdAt), asc(messages.role), desc(messages.id))
      .limit(8);
    const chunks =
      contextMode(selected, threshold) === "context_cache"
        ? await readChunks(tx, scope)
        : [];
    return { sources: selected, history: history.reverse(), chunks };
  });
}

export function chatRetrieval(
  scope: ChatScope,
  snapshot: readonly ContextSource[],
) {
  function readSnapshot<T>(read: (tx: DbTransaction) => Promise<T>) {
    return withTenant(scope.tenantId, async (tx) => {
      const current = await selectedSources(tx, scope);
      if (
        current.some((source, index) => {
          const expected = snapshot[index];
          return (
            source.id !== expected?.id ||
            source.contentHash !== expected.contentHash
          );
        })
      )
        throw new AppError(
          "VALIDATION_ERROR",
          "Selected sources changed. Retry this chat turn.",
          409,
        );
      return read(tx);
    });
  }

  return {
    search(query: string, embedding: readonly number[]) {
      return readSnapshot(async (tx) => {
        const candidates = await hybridSearchChunks(tx, {
          notebookId: scope.notebookId,
          activeSourceIds: scope.activeSourceIds,
          query,
          embedding,
        });
        if (!candidates.length) return [];
        const rows = await readChunks(
          tx,
          scope,
          sql`${sourceChunks.id} = ANY(${sql.param(candidates.map(({ id }) => id))}::uuid[])`,
        );
        const byId = new Map(rows.map((row) => [row.chunkId, row]));
        return candidates.flatMap(({ id }) => byId.get(id) ?? []);
      });
    },
    neighbors(seeds: readonly ContextChunk[]) {
      if (!seeds.length) return Promise.resolve([]);
      const positions = seeds.map((seed) =>
        and(
          eq(sourceChunks.sourceId, seed.sourceId),
          or(
            eq(sourceChunks.chunkIndex, seed.chunkIndex - 1),
            eq(sourceChunks.chunkIndex, seed.chunkIndex + 1),
          ),
        ),
      );
      return readSnapshot(async (tx) =>
        readChunks(tx, scope, or(...positions)),
      );
    },
  };
}
