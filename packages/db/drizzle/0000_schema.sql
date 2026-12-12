CREATE TABLE "artifacts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"notebook_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"status" text DEFAULT 'queued' NOT NULL,
	"source_snapshot_ids" uuid[] NOT NULL,
	"prompt_version" text NOT NULL,
	"payload" jsonb,
	"audio_key" text,
	"audio_duration_seconds" integer,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "context_caches" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"notebook_id" uuid NOT NULL,
	"fingerprint" text NOT NULL,
	"provider" text NOT NULL,
	"model_id" text NOT NULL,
	"provider_cache_id" text,
	"token_count" integer NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "messages" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"notebook_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"role" text NOT NULL,
	"content" text NOT NULL,
	"active_source_ids" uuid[] NOT NULL,
	"citations" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"retrieval_mode" text,
	"model_used" text,
	"guardrail_meta" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "notebooks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"title" text NOT NULL,
	"description" text,
	"total_tokens" integer DEFAULT 0 NOT NULL,
	"next_source_ordinal" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "notebooks_tenant_id_key" UNIQUE("tenant_id","id")
);
--> statement-breakpoint
CREATE TABLE "source_chunks" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"notebook_id" uuid NOT NULL,
	"source_id" uuid NOT NULL,
	"chunk_index" integer NOT NULL,
	"chunk_code" text NOT NULL,
	"heading_path" text,
	"content" text NOT NULL,
	"token_count" integer NOT NULL,
	"page_number" integer,
	"start_char" integer,
	"end_char" integer,
	"timestamp_start" integer,
	"timestamp_end" integer,
	"bbox" jsonb,
	"quarantined" boolean DEFAULT false NOT NULL,
	"embedding" vector(1536),
	"fts" "tsvector" GENERATED ALWAYS AS (to_tsvector('english', coalesce("heading_path", '') || ' ' || "content")) STORED
);
--> statement-breakpoint
CREATE TABLE "sources" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"notebook_id" uuid NOT NULL,
	"source_ordinal" integer NOT NULL,
	"type" text NOT NULL,
	"title" text NOT NULL,
	"original_url" text,
	"storage_key" text,
	"mime_type" text,
	"byte_size" integer,
	"page_count" integer,
	"duration_seconds" integer,
	"content_hash" text,
	"status" text DEFAULT 'pending_upload' NOT NULL,
	"processing_stage" text,
	"injection_risk" text DEFAULT 'none' NOT NULL,
	"token_count" integer DEFAULT 0 NOT NULL,
	"extracted_markdown" text,
	"summary" text,
	"suggested_questions" jsonb DEFAULT '[]'::jsonb,
	"origin_artifact_id" uuid,
	"error_code" text,
	"error_message" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "sources_tenant_notebook_id_key" UNIQUE("tenant_id","notebook_id","id")
);
--> statement-breakpoint
CREATE TABLE "tenants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"plan" text DEFAULT 'free' NOT NULL,
	"monthly_token_quota" integer DEFAULT 2000000 NOT NULL,
	"monthly_audio_seconds_quota" integer DEFAULT 1800 NOT NULL,
	"guardrail_failure_mode" text DEFAULT 'fail_open_deterministic' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "usage_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"tenant_id" uuid NOT NULL,
	"user_id" text NOT NULL,
	"notebook_id" uuid,
	"operation" text NOT NULL,
	"provider" text NOT NULL,
	"model" text NOT NULL,
	"input_tokens" integer DEFAULT 0 NOT NULL,
	"cached_input_tokens" integer DEFAULT 0 NOT NULL,
	"output_tokens" integer DEFAULT 0 NOT NULL,
	"audio_seconds" integer DEFAULT 0 NOT NULL,
	"estimated_cost_micro_usd" integer DEFAULT 0 NOT NULL,
	"trace_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "artifacts" ADD CONSTRAINT "artifacts_tenant_notebook_fk" FOREIGN KEY ("tenant_id","notebook_id") REFERENCES "public"."notebooks"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "context_caches" ADD CONSTRAINT "ctx_cache_tenant_notebook_fk" FOREIGN KEY ("tenant_id","notebook_id") REFERENCES "public"."notebooks"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "messages" ADD CONSTRAINT "messages_tenant_notebook_fk" FOREIGN KEY ("tenant_id","notebook_id") REFERENCES "public"."notebooks"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "notebooks" ADD CONSTRAINT "notebooks_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "source_chunks" ADD CONSTRAINT "chunks_tenant_notebook_source_fk" FOREIGN KEY ("tenant_id","notebook_id","source_id") REFERENCES "public"."sources"("tenant_id","notebook_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "sources" ADD CONSTRAINT "sources_tenant_notebook_fk" FOREIGN KEY ("tenant_id","notebook_id") REFERENCES "public"."notebooks"("tenant_id","id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "usage_ledger" ADD CONSTRAINT "usage_ledger_tenant_id_tenants_id_fk" FOREIGN KEY ("tenant_id") REFERENCES "public"."tenants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "artifacts_tenant_nb_idx" ON "artifacts" USING btree ("tenant_id","notebook_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ctx_cache_tenant_fp_uidx" ON "context_caches" USING btree ("tenant_id","fingerprint","model_id");--> statement-breakpoint
CREATE INDEX "messages_tenant_nb_created_idx" ON "messages" USING btree ("tenant_id","notebook_id","created_at");--> statement-breakpoint
CREATE INDEX "notebooks_tenant_user_idx" ON "notebooks" USING btree ("tenant_id","user_id");--> statement-breakpoint
CREATE INDEX "chunks_tenant_nb_src_idx" ON "source_chunks" USING btree ("tenant_id","notebook_id","source_id");--> statement-breakpoint
CREATE UNIQUE INDEX "chunks_nb_code_uidx" ON "source_chunks" USING btree ("notebook_id","chunk_code");--> statement-breakpoint
CREATE INDEX "chunks_embedding_hnsw_idx" ON "source_chunks" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "chunks_fts_gin_idx" ON "source_chunks" USING gin ("fts");--> statement-breakpoint
CREATE INDEX "sources_tenant_notebook_idx" ON "sources" USING btree ("tenant_id","notebook_id");--> statement-breakpoint
CREATE UNIQUE INDEX "sources_notebook_ordinal_uidx" ON "sources" USING btree ("notebook_id","source_ordinal");--> statement-breakpoint
CREATE INDEX "usage_tenant_created_idx" ON "usage_ledger" USING btree ("tenant_id","created_at");