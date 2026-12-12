import { sql, type SQL } from "drizzle-orm";
import {
  boolean,
  customType,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  vector,
} from "drizzle-orm/pg-core";
import type {
  ArtifactStatus,
  ArtifactType,
  BoundingBox,
  CitationRecord,
  MessageRole,
  SourceStatus,
  SourceType,
} from "@repo/shared/types";
import type { NotebookDispatch } from "@repo/shared/ingestion";

export const EMBEDDING_DIMENSIONS = 1536;

export const notebookDispatches = pgTable(
  "notebook_dispatches",
  {
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    payload: jsonb("payload").$type<NotebookDispatch>().notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    completedAt: timestamp("completed_at", { withTimezone: true }),
  },
  (table) => [
    unique("notebook_dispatches_tenant_key").on(table.tenantId, table.key),
  ],
);

const tsvector = customType<{ data: string }>({ dataType: () => "tsvector" });

export const tenants = pgTable("tenants", {
  id: uuid("id").defaultRandom().primaryKey(),
  name: text("name").notNull(),
  plan: text("plan", { enum: ["free", "pro", "enterprise"] })
    .default("free")
    .notNull(),
  monthlyTokenQuota: integer("monthly_token_quota")
    .default(2_000_000)
    .notNull(),
  monthlyAudioSecondsQuota: integer("monthly_audio_seconds_quota")
    .default(1800)
    .notNull(),
  guardrailFailureMode: text("guardrail_failure_mode", {
    enum: ["fail_closed", "fail_open_deterministic"],
  })
    .default("fail_open_deterministic")
    .notNull(),
  createdAt: timestamp("created_at", { withTimezone: true })
    .defaultNow()
    .notNull(),
});

export const notebooks = pgTable(
  "notebooks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id, { onDelete: "cascade" }),
    userId: text("user_id").notNull(),
    title: text("title").notNull(),
    description: text("description"),
    totalTokens: integer("total_tokens").default(0).notNull(),
    nextSourceOrdinal: integer("next_source_ordinal").default(1).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    unique("notebooks_tenant_id_key").on(table.tenantId, table.id),
    index("notebooks_tenant_user_idx").on(table.tenantId, table.userId),
  ],
);

export const sources = pgTable(
  "sources",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    notebookId: uuid("notebook_id").notNull(),
    sourceOrdinal: integer("source_ordinal").notNull(),
    type: text("type").$type<SourceType>().notNull(),
    title: text("title").notNull(),
    originalUrl: text("original_url"),
    storageKey: text("storage_key"),
    mimeType: text("mime_type"),
    byteSize: integer("byte_size"),
    pageCount: integer("page_count"),
    durationSeconds: integer("duration_seconds"),
    contentHash: text("content_hash"),
    status: text("status")
      .$type<SourceStatus>()
      .default("pending_upload")
      .notNull(),
    processingStage: text("processing_stage"),
    injectionRisk: text("injection_risk", { enum: ["none", "low", "high"] })
      .default("none")
      .notNull(),
    tokenCount: integer("token_count").default(0).notNull(),
    extractedMarkdown: text("extracted_markdown"),
    summary: text("summary"),
    suggestedQuestions: jsonb("suggested_questions")
      .$type<string[]>()
      .default([]),
    originArtifactId: uuid("origin_artifact_id"),
    errorCode: text("error_code"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      name: "sources_tenant_notebook_fk",
      columns: [table.tenantId, table.notebookId],
      foreignColumns: [notebooks.tenantId, notebooks.id],
    }).onDelete("cascade"),
    unique("sources_tenant_notebook_id_key").on(
      table.tenantId,
      table.notebookId,
      table.id,
    ),
    index("sources_tenant_notebook_idx").on(table.tenantId, table.notebookId),
    uniqueIndex("sources_notebook_ordinal_uidx").on(
      table.notebookId,
      table.sourceOrdinal,
    ),
  ],
);

export const sourceChunks = pgTable(
  "source_chunks",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    notebookId: uuid("notebook_id").notNull(),
    sourceId: uuid("source_id").notNull(),
    chunkIndex: integer("chunk_index").notNull(),
    chunkCode: text("chunk_code").notNull(),
    headingPath: text("heading_path"),
    content: text("content").notNull(),
    tokenCount: integer("token_count").notNull(),
    pageNumber: integer("page_number"),
    startChar: integer("start_char"),
    endChar: integer("end_char"),
    timestampStart: integer("timestamp_start"),
    timestampEnd: integer("timestamp_end"),
    bbox: jsonb("bbox").$type<BoundingBox>(),
    quarantined: boolean("quarantined").default(false).notNull(),
    embedding: vector("embedding", { dimensions: EMBEDDING_DIMENSIONS }),
    fts: tsvector("fts").generatedAlwaysAs(
      (): SQL =>
        sql`to_tsvector('english', coalesce("heading_path", '') || ' ' || "content")`,
    ),
  },
  (table) => [
    foreignKey({
      name: "chunks_tenant_notebook_source_fk",
      columns: [table.tenantId, table.notebookId, table.sourceId],
      foreignColumns: [sources.tenantId, sources.notebookId, sources.id],
    }).onDelete("cascade"),
    index("chunks_tenant_nb_src_idx").on(
      table.tenantId,
      table.notebookId,
      table.sourceId,
    ),
    uniqueIndex("chunks_nb_code_uidx").on(table.notebookId, table.chunkCode),
    index("chunks_embedding_hnsw_idx").using(
      "hnsw",
      table.embedding.op("vector_cosine_ops"),
    ),
    index("chunks_fts_gin_idx").using("gin", table.fts),
  ],
);

export const contextCaches = pgTable(
  "context_caches",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    notebookId: uuid("notebook_id").notNull(),
    fingerprint: text("fingerprint").notNull(),
    provider: text("provider", {
      enum: ["google", "anthropic", "openai"],
    }).notNull(),
    modelId: text("model_id").notNull(),
    providerCacheId: text("provider_cache_id"),
    tokenCount: integer("token_count").notNull(),
    expiresAt: timestamp("expires_at", { withTimezone: true }).notNull(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      name: "ctx_cache_tenant_notebook_fk",
      columns: [table.tenantId, table.notebookId],
      foreignColumns: [notebooks.tenantId, notebooks.id],
    }).onDelete("cascade"),
    uniqueIndex("ctx_cache_tenant_fp_uidx").on(
      table.tenantId,
      table.fingerprint,
      table.modelId,
    ),
  ],
);

export const messages = pgTable(
  "messages",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    notebookId: uuid("notebook_id").notNull(),
    userId: text("user_id").notNull(),
    role: text("role").$type<MessageRole>().notNull(),
    content: text("content").notNull(),
    activeSourceIds: uuid("active_source_ids").array().notNull(),
    citations: jsonb("citations")
      .$type<CitationRecord[]>()
      .default([])
      .notNull(),
    retrievalMode: text("retrieval_mode", {
      enum: ["context_cache", "hybrid_rag"],
    }),
    modelUsed: text("model_used"),
    guardrailMeta: jsonb("guardrail_meta").$type<Record<string, unknown>>(),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      name: "messages_tenant_notebook_fk",
      columns: [table.tenantId, table.notebookId],
      foreignColumns: [notebooks.tenantId, notebooks.id],
    }).onDelete("cascade"),
    index("messages_tenant_nb_created_idx").on(
      table.tenantId,
      table.notebookId,
      table.createdAt,
    ),
  ],
);

export const artifacts = pgTable(
  "artifacts",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id").notNull(),
    notebookId: uuid("notebook_id").notNull(),
    userId: text("user_id").notNull(),
    type: text("type").$type<ArtifactType>().notNull(),
    title: text("title").notNull(),
    status: text("status").$type<ArtifactStatus>().default("queued").notNull(),
    sourceSnapshotIds: uuid("source_snapshot_ids").array().notNull(),
    promptVersion: text("prompt_version").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>(),
    audioKey: text("audio_key"),
    audioDurationSeconds: integer("audio_duration_seconds"),
    errorMessage: text("error_message"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    foreignKey({
      name: "artifacts_tenant_notebook_fk",
      columns: [table.tenantId, table.notebookId],
      foreignColumns: [notebooks.tenantId, notebooks.id],
    }).onDelete("cascade"),
    index("artifacts_tenant_nb_idx").on(table.tenantId, table.notebookId),
  ],
);

export const usageLedger = pgTable(
  "usage_ledger",
  {
    id: uuid("id").defaultRandom().primaryKey(),
    tenantId: uuid("tenant_id")
      .notNull()
      .references(() => tenants.id),
    userId: text("user_id").notNull(),
    notebookId: uuid("notebook_id"),
    operation: text("operation", {
      enum: [
        "chat",
        "embedding",
        "rerank",
        "summary",
        "artifact",
        "audio_tts",
        "eval",
      ],
    }).notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    inputTokens: integer("input_tokens").default(0).notNull(),
    cachedInputTokens: integer("cached_input_tokens").default(0).notNull(),
    outputTokens: integer("output_tokens").default(0).notNull(),
    audioSeconds: integer("audio_seconds").default(0).notNull(),
    estimatedCostMicroUsd: integer("estimated_cost_micro_usd")
      .default(0)
      .notNull(),
    traceId: text("trace_id"),
    createdAt: timestamp("created_at", { withTimezone: true })
      .defaultNow()
      .notNull(),
  },
  (table) => [
    index("usage_tenant_created_idx").on(table.tenantId, table.createdAt),
  ],
);
