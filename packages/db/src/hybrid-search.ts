import { AppError } from "@repo/shared/errors";
import type { BoundingBox } from "@repo/shared/types";
import { sql } from "drizzle-orm";
import { z } from "zod";
import { EMBEDDING_DIMENSIONS, sourceChunks, sources } from "./schema.js";
import type { DbTransaction } from "./with-tenant.js";

const CANDIDATE_LIMIT = 60;
const RRF_CONSTANT = 60;

const searchInput = z.object({
  notebookId: z.string().uuid(),
  activeSourceIds: z.array(z.string().uuid()),
  query: z.string(),
  embedding: z
    .array(z.number().finite().transform(Math.fround).refine(Number.isFinite))
    .length(EMBEDDING_DIMENSIONS)
    .refine((embedding) => embedding.some((value) => value !== 0)),
});

export interface HybridSearchInput {
  notebookId: string;
  activeSourceIds: readonly string[];
  query: string;
  embedding: readonly number[];
}

export type HybridSearchChunk = {
  id: string;
  sourceId: string;
  sourceTitle: string;
  chunkCode: string;
  headingPath: string | null;
  content: string;
  pageNumber: number | null;
  startChar: number | null;
  endChar: number | null;
  timestampStart: number | null;
  timestampEnd: number | null;
  bbox: BoundingBox | null;
  rrfScore: number;
};

export async function hybridSearchChunks(
  tx: DbTransaction,
  input: HybridSearchInput,
): Promise<HybridSearchChunk[]> {
  const parsed = searchInput.safeParse(input);
  if (!parsed.success)
    throw new AppError("VALIDATION_ERROR", "Invalid hybrid search input.", 400);
  const { notebookId, activeSourceIds, query, embedding } = parsed.data;
  if (!activeSourceIds.length) return [];

  const filters = sql`
    ${sourceChunks.tenantId} = ${tx.tenantId}::uuid
    AND ${sourceChunks.notebookId} = ${notebookId}::uuid
    AND ${sourceChunks.sourceId} = ANY(${sql.param(activeSourceIds)}::uuid[])
    AND NOT ${sourceChunks.quarantined}
  `;
  const vector = JSON.stringify(embedding);

  await tx.execute(sql`SET LOCAL hnsw.iterative_scan = strict_order`);
  const rows = await tx.execute<HybridSearchChunk>(sql`
    WITH semantic_candidates AS MATERIALIZED (
      SELECT ${sourceChunks.id} AS id, ${sourceChunks.embedding} <=> ${vector}::vector AS distance
      FROM ${sourceChunks}
      WHERE ${filters} AND ${sourceChunks.embedding} IS NOT NULL AND vector_norm(${sourceChunks.embedding}) > 0
      ORDER BY distance
      LIMIT ${CANDIDATE_LIMIT}
    ),
    semantic_ranked AS (
      SELECT id, row_number() OVER (ORDER BY distance, id) AS rank
      FROM semantic_candidates
    ),
    keyword_query AS (
      SELECT websearch_to_tsquery('english', ${query}) AS terms
    ),
    keyword_candidates AS MATERIALIZED (
      SELECT ${sourceChunks.id} AS id, ts_rank_cd(${sourceChunks.fts}, terms) AS relevance
      FROM ${sourceChunks} CROSS JOIN keyword_query
      WHERE ${filters} AND ${sourceChunks.fts} @@ terms
      ORDER BY relevance DESC, id
      LIMIT ${CANDIDATE_LIMIT}
    ),
    keyword_ranked AS (
      SELECT id, row_number() OVER (ORDER BY relevance DESC, id) AS rank
      FROM keyword_candidates
    ),
    fused AS (
      SELECT coalesce(semantic.id, keyword.id) AS id,
        coalesce(1.0 / (${RRF_CONSTANT}::int + semantic.rank), 0.0) +
        coalesce(1.0 / (${RRF_CONSTANT}::int + keyword.rank), 0.0) AS score
      FROM semantic_ranked semantic
      FULL OUTER JOIN keyword_ranked keyword ON keyword.id = semantic.id
    )
    SELECT
      ${sourceChunks.id} AS id,
      ${sourceChunks.sourceId} AS "sourceId",
      ${sources.title} AS "sourceTitle",
      ${sourceChunks.chunkCode} AS "chunkCode",
      ${sourceChunks.headingPath} AS "headingPath",
      ${sourceChunks.content} AS content,
      ${sourceChunks.pageNumber} AS "pageNumber",
      ${sourceChunks.startChar} AS "startChar",
      ${sourceChunks.endChar} AS "endChar",
      ${sourceChunks.timestampStart} AS "timestampStart",
      ${sourceChunks.timestampEnd} AS "timestampEnd",
      ${sourceChunks.bbox} AS bbox,
      fused.score::double precision AS "rrfScore"
    FROM fused
    JOIN ${sourceChunks} ON ${sourceChunks.id} = fused.id
    JOIN ${sources} ON ${sources.id} = ${sourceChunks.sourceId}
      AND ${sources.tenantId} = ${sourceChunks.tenantId}
      AND ${sources.notebookId} = ${sourceChunks.notebookId}
    ORDER BY fused.score DESC, ${sourceChunks.id}
    LIMIT ${CANDIDATE_LIMIT}
  `);
  return [...rows];
}
