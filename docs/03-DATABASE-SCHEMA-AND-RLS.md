# 03 — Database Schema, Indexes & PostgreSQL Row-Level Security

## 1. Multi-Tenancy Strategy (Defense at the DB Engine)

Every business table carries a non-null `tenant_id UUID` column and enforces **PostgreSQL Row-Level Security (RLS)** with `FORCE ROW LEVEL SECURITY`.

- **Migrator Role (`db_migrator`):** Used strictly in CI/CD migrations (`drizzle-kit migrate`). Owns tables and extensions.
- **Application Role (`app_user`):** Used by `apps/web` and `apps/worker`. Has `SELECT, INSERT, UPDATE, DELETE` on public tables and **NO** `SUPERUSER` or `BYPASSRLS` privilege.
- **Fail-Closed Policy:** If a developer forgets to call `withTenant()`, `current_setting('app.current_tenant_id', true)` returns `NULL`, causing every RLS policy predicate to evaluate to `false` (zero rows returned, writes rejected).

## 2. Mandatory Transaction Wrapper (`packages/db/src/with-tenant.ts`)

```ts
import { sql } from "drizzle-orm";
import { db, type DbTransaction } from "./client";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function withTenant<T>(
  tenantId: string,
  fn: (tx: DbTransaction) => Promise<T>
): Promise<T> {
  if (!UUID_RE.test(tenantId)) {
    throw new Error("Invalid tenantId format");
  }

  return db.transaction(async (tx) => {
    // Third arg `true` scopes the setting strictly to the current transaction (safe for PgBouncer transaction pooling)
    await tx.execute(
      sql`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`
    );
    return fn(tx);
  });
}
```

## 3. Complete Drizzle Schema (`packages/db/src/schema.ts`)

```ts
import {
  pgTable,
  uuid,
  text,
  integer,
  boolean,
  timestamp,
  jsonb,
  index,
  uniqueIndex,
  vector,
  customType,
} from "drizzle-orm/pg-core";
import { sql, type SQL } from "drizzle-orm";

// Custom tsvector column type for generated full-text search
const tsvector = customType<{ data: string }>({
  dataType() {
    return "tsvector";
  },
});

export interface BoundingBox {
  x: number; // Normalized 0..1 from left
  y: number; // Normalized 0..1 from top
  w: number; // Normalized width
  h: number; // Normalized height
}

export interface CitationRecord {
  chunkCode: string;      // e.g. "S1-C4"
  sourceId: string;
  sourceTitle: string;
  chunkId: string;
  pageNumber: number | null;
  startChar: number | null;
  endChar: number | null;
  timestampStart: number | null;
  bbox: BoundingBox | null;
  excerpt: string;
}

// 1. TENANTS (Organizations / Personal Workspaces)
export const tenants = pgTable("tenants", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  plan: text("plan", { enum: ["free", "pro", "enterprise"] }).default("free").notNull(),
  monthlyTokenQuota: integer("monthly_token_quota").default(2_000_000).notNull(),
  monthlyAudioSecondsQuota: integer("monthly_audio_seconds_quota").default(1800).notNull(),
  guardrailFailureMode: text("guardrail_failure_mode", {
    enum: ["fail_closed", "fail_open_deterministic"],
  })
    .default("fail_open_deterministic")
    .notNull(),
  createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
});

// 2. NOTEBOOKS
export const notebooks = pgTable(
  "notebooks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .references(() => tenants.id, { onDelete: "cascade" })
      .notNull(),
    userId: text("user_id").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    totalTokens: integer("total_tokens").default(0).notNull(),
    nextSourceOrdinal: integer("next_source_ordinal").default(1).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("notebooks_tenant_user_idx").on(t.tenantId, t.userId)]
);

// 3. SOURCES
export const sources = pgTable(
  "sources",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    notebookId: uuid("notebook_id")
      .references(() => notebooks.id, { onDelete: "cascade" })
      .notNull(),
    sourceOrdinal: integer("source_ordinal").notNull(), // S1, S2, S3... stable per notebook
    type: text("type", {
      enum: ["pdf", "docx", "url", "youtube", "audio", "markdown", "note"],
    }).notNull(),
    title: text("title").notNull(),
    originalUrl: text("original_url"),
    storageKey: text("storage_key"),
    mimeType: text("mime_type"),
    byteSize: integer("byte_size"),
    pageCount: integer("page_count"),
    durationSeconds: integer("duration_seconds"),
    contentHash: text("content_hash"), // SHA-256 of normalized extracted_markdown
    status: text("status", {
      enum: ["pending_upload", "queued", "scanning", "parsing", "indexing", "ready", "failed"],
    })
      .default("pending_upload")
      .notNull(),
    processingStage: text("processing_stage"),
    injectionRisk: text("injection_risk", { enum: ["none", "low", "high"] })
      .default("none")
      .notNull(),
    tokenCount: integer("token_count").default(0).notNull(),
    extractedMarkdown: text("extracted_markdown"),
    summary: text("summary"),
    suggestedQuestions: jsonb("suggested_questions").$type<string[]>().default([]),
    originArtifactId: uuid("origin_artifact_id"), // Populated when promoted from a Studio Note
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [
    index("sources_tenant_notebook_idx").on(t.tenantId, t.notebookId),
    uniqueIndex("sources_notebook_ordinal_uidx").on(t.notebookId, t.sourceOrdinal),
  ]
);

// 4. SOURCE CHUNKS (Indexed for Vector + Full-Text Hybrid Retrieval)
export const sourceChunks = pgTable(
  "source_chunks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    notebookId: uuid("notebook_id")
      .references(() => notebooks.id, { onDelete: "cascade" })
      .notNull(),
    sourceId: uuid("source_id")
      .references(() => sources.id, { onDelete: "cascade" })
      .notNull(),
    chunkIndex: integer("chunk_index").notNull(),
    chunkCode: text("chunk_code").notNull(), // e.g. "S1-C4"
    headingPath: text("heading_path"),       // e.g. "Methods > Sample Selection"
    content: text("content").notNull(),
    tokenCount: integer("token_count").notNull(),
    pageNumber: integer("page_number"),
    startChar: integer("start_char"),
    endChar: integer("end_char"),
    timestampStart: integer("timestamp_start"), // seconds (for audio/youtube)
    timestampEnd: integer("timestamp_end"),
    bbox: jsonb("bbox").$type<BoundingBox | null>(),
    quarantined: boolean("quarantined").default(false).notNull(),
    embedding: vector("embedding", { dimensions: 1536 }),
    fts: tsvector("fts").generatedAlwaysAs(
      (): SQL => sql`to_tsvector('english', coalesce(${sourceChunks.headingPath}, '') || ' ' || ${sourceChunks.content})`
    ),
  },
  (t) => [
    index("chunks_tenant_nb_src_idx").on(t.tenantId, t.notebookId, t.sourceId),
    uniqueIndex("chunks_nb_code_uidx").on(t.notebookId, t.chunkCode),
    index("chunks_embedding_hnsw_idx").using("hnsw", t.embedding.op("vector_cosine_ops")),
    index("chunks_fts_gin_idx").using("gin", t.fts),
  ]
);

// 5. CONTEXT CACHES (Tracks provider prompt/context cache handles & TTLs)
export const contextCaches = pgTable(
  "context_caches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    notebookId: uuid("notebook_id")
      .references(() => notebooks.id, { onDelete: "cascade" })
      .notNull(),
    fingerprint: text("fingerprint").notNull(), // sha256(notebookId + sorted(sourceId:contentHash))
    provider: text("provider", { enum: ["google", "anthropic", "openai"] }).notNull(),
    modelId: text("model_id").notNull(),
    providerCacheId: text("provider_cache_id"), // Explicit cache resource name if applicable
    tokenCount: integer("token_count").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [uniqueIndex("ctx_cache_tenant_fp_uidx").on(t.tenantId, t.fingerprint, t.modelId)]
);

// 6. CHAT MESSAGES
export const messages = pgTable(
  "messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    notebookId: uuid("notebook_id")
      .references(() => notebooks.id, { onDelete: "cascade" })
      .notNull(),
    userId: text("user_id").notNull(),
    role: text("role", { enum: ["user", "assistant"] }).notNull(),
    content: text("content").notNull(),
    activeSourceIds: uuid("active_source_ids").array().notNull(),
    citations: jsonb("citations").$type<CitationRecord[]>().default([]).notNull(),
    retrievalMode: text("retrieval_mode", { enum: ["context_cache", "hybrid_rag"] }),
    modelUsed: text("model_used"),
    guardrailMeta: jsonb("guardrail_meta").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("messages_tenant_nb_created_idx").on(t.tenantId, t.notebookId, t.createdAt)]
);

// 7. STUDIO ARTIFACTS (Notes, Study Guides, Timelines, FAQs, Mind Maps, Audio Overviews)
export const artifacts = pgTable(
  "artifacts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    notebookId: uuid("notebook_id")
      .references(() => notebooks.id, { onDelete: "cascade" })
      .notNull(),
    userId: text("user_id").notNull(),
    type: text("type", {
      enum: ["note", "study_guide", "timeline", "faq", "mind_map", "audio_overview"],
    }).notNull(),
    title: text("title").notNull(),
    status: text("status", { enum: ["queued", "generating", "verifying", "synthesizing", "ready", "failed"] })
      .default("queued")
      .notNull(),
    sourceSnapshotIds: uuid("source_snapshot_ids").array().notNull(),
    promptVersion: text("prompt_version").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>(),
    audioKey: text("audio_key"),
    audioDurationSeconds: integer("audio_duration_seconds"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("artifacts_tenant_nb_idx").on(t.tenantId, t.notebookId)]
);

// 8. USAGE LEDGER (Immutable Billing, Quotas & Cost Analytics)
export const usageLedger = pgTable(
  "usage_ledger",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    userId: text("user_id").notNull(),
    notebookId: uuid("notebook_id"),
    operation: text("operation", {
      enum: ["chat", "embedding", "rerank", "summary", "artifact", "audio_tts", "eval"],
    }).notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").default(0).notNull(),
    cachedInputTokens: integer("cached_input_tokens").default(0).notNull(),
    outputTokens: integer("output_tokens").default(0).notNull(),
    audioSeconds: integer("audio_seconds").default(0).notNull(),
    estimatedCostMicroUsd: integer("estimated_cost_micro_usd").default(0).notNull(),
    traceId: text("trace_id"),
    createdAt: timestamp("created_at", { withTimezone: true }).defaultNow().notNull(),
  },
  (t) => [index("usage_tenant_created_idx").on(t.tenantId, t.createdAt)]
);
```

## 4. Custom Migration: Extensions & RLS Policies (`0001_extensions_and_rls.sql`)

```sql
CREATE EXTENSION IF NOT EXISTS vector;
CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- Apply strict RLS to every tenant-scoped table
DO $$
DECLARE
  tbl text;
BEGIN
  FOREACH tbl IN ARRAY ARRAY[
    'notebooks',
    'sources',
    'source_chunks',
    'context_caches',
    'messages',
    'artifacts',
    'usage_ledger'
  ]
  LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY;', tbl);
    EXECUTE format('DROP POLICY IF EXISTS tenant_isolation ON %I;', tbl);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I
       USING (tenant_id = current_setting(''app.current_tenant_id'', true)::uuid)
       WITH CHECK (tenant_id = current_setting(''app.current_tenant_id'', true)::uuid);',
      tbl
    );
  END LOOP;
END $$;
```

## 5. Hybrid Retrieval SQL Query (Dense + BM25/tsvector via RRF)

Execute inside `withTenant(tenantId, ...)` so PostgreSQL RLS automatically guards every CTE scan:

```sql
WITH semantic_search AS (
  SELECT
    id,
    ROW_NUMBER() OVER (ORDER BY embedding <=> $1::vector) AS rank
  FROM source_chunks
  WHERE notebook_id = $2
    AND source_id = ANY($3::uuid[])
    AND quarantined = FALSE
  ORDER BY embedding <=> $1::vector
  LIMIT 60
),
keyword_search AS (
  SELECT
    id,
    ROW_NUMBER() OVER (ORDER BY ts_rank_cd(fts, websearch_to_tsquery('english', $4)) DESC) AS rank
  FROM source_chunks
  WHERE notebook_id = $2
    AND source_id = ANY($3::uuid[])
    AND quarantined = FALSE
    AND fts @@ websearch_to_tsquery('english', $4)
  ORDER BY ts_rank_cd(fts, websearch_to_tsquery('english', $4)) DESC
  LIMIT 60
),
rrf_merged AS (
  SELECT
    COALESCE(s.id, k.id) AS id,
    COALESCE(1.0 / (60 + s.rank), 0.0) + COALESCE(1.0 / (60 + k.rank), 0.0) AS rrf_score
  FROM semantic_search s
  FULL OUTER JOIN keyword_search k ON s.id = k.id
)
SELECT
  c.id,
  c.source_id,
  src.title AS source_title,
  c.chunk_code,
  c.heading_path,
  c.content,
  c.page_number,
  c.start_char,
  c.end_char,
  c.timestamp_start,
  c.bbox,
  m.rrf_score
FROM rrf_merged m
JOIN source_chunks c ON c.id = m.id
JOIN sources src ON src.id = c.source_id
ORDER BY m.rrf_score DESC
LIMIT 60;
```

> **Note on HNSW + Filtering:** In `pgvector >= 0.8`, set `SET LOCAL hnsw.iterative_scan = strict_order;` inside the transaction when filtering heavily by `notebook_id` and `source_id` so HNSW never under-returns results for small source subsets.
