# 01 — System Architecture

## 1. Five-Plane Topology

Notebook Studio separates synchronous user interactions from compute-heavy document processing, LLM orchestration, security enforcement, and data persistence.

```text
                             ┌───────────────────────────────────────────┐
                             │       CLIENT (Next.js App Router UI)      │
                             │  [Sources & PDF.js] [Grounded Chat] [Studio]
                             └──────┬──────────────┬───────────────┬─────┘
                    Presigned PUT   │              │ HTTPS / SSE   │ Polling / SSE
                                    ▼              ▼               ▼
┌──────────────────────────────────────────────────────────────────────────────────────┐
│                       EDGE & SECURITY PERIMETER (Cloudflare / WAF)                   │
│       Auth (Better Auth / JWT)  •  Redis Sliding-Window Rate Limits  •  Quotas       │
└───────────────────────────────────┬──────────────────────────────┬───────────────────┘
                                    │                              │
          ┌─────────────────────────▼──────────┐    ┌──────────────▼──────────────────┐
          │        APP & API PLANE             │    │    ASYNC WORKER PLANE           │
          │     (apps/web — Next.js API)       │    │ (apps/worker — BullMQ / Redis)  │
          │                                    │    │                                 │
          │ • Notebook & Source CRUD           │    │ [Queue: ingestion]              │
          │ • Chat Streaming Controller        ├────► • Magic-byte + ClamAV Scan      │
          │ • Presigned R2 URL Signer          │    │ • SSRF-Safe Egress Proxy        │
          │ • Artifact & Note-to-Source API    │    │ • Layout Parser (Docling/Llama) │
          │ • SSE Event Stream (source/studio) │    │ • Sanitizer + Injection Scanner │
          └─────────────────┬──────────────────┘    │ • Chunking + Batch Embeddings   │
                            │                       │ • Auto Source Summary (Fast LLM)│
                            ▼                       │                                 │
          ┌────────────────────────────────────┐    │ [Queue: studio]                 │
          │   AI ORCHESTRATION & GUARDRAILS    │    │ • Study Guide/Timeline/MindMap  │
          │          (packages/ai)             │    │ • Audio Script Gen (Flagship)   │
          │                                    │    │ • Pre-TTS Faithfulness Gate     │
          │ 1. Input Guard (Regex + Classifier)│    │ • Multi-Voice TTS + FFmpeg      │
          │ 2. Context Router:                 │    └──────────────┬──────────────────┘
          │    ├─ <200k tok ──► Context Cache  │                   │
          │    └─ >=200k tok ─► Hybrid Search  │                   │
          │                     + Reranker     │                   │
          │ 3. Tiered Model Router             │                   │
          │ 4. Stream Guard (TransformStream)  │                   │
          │    • Citation ID Verifier          │                   │
          │    • Exfil Image & PII Scrubber    │                   │
          └─────────────────┬──────────────────┘                   │
                            │                                      │
┌───────────────────────────▼──────────────────────────────────────▼───────────────────┐
│                         DATA, STORAGE & OBSERVABILITY PLANE                          │
│                                                                                      │
│  ┌─────────────────────────┐  ┌──────────────────┐  ┌─────────────────────────────┐  │
│  │ PostgreSQL 16 + RLS     │  │ Object Storage   │  │ Redis 7 (Upstash / Valkey)  │  │
│  │ • pgvector (HNSW)       │  │ (Cloudflare R2)  │  │ • BullMQ Job Queues & DLQ   │  │
│  │ • tsvector (GIN / BM25) │  │ • quarantine/    │  │ • Sliding-Window Rate Limit │  │
│  │ • Chunks + BBoxes JSONB │  │ • verified/      │  │ • Context Cache Registry    │  │
│  │ • usage_ledger          │  │ • audio/         │  │ • Pub/Sub SSE Notifications │  │
│  └─────────────────────────┘  └──────────────────┘  └─────────────────────────────┘  │
│                                                                                      │
│     Langfuse (LLM Traces/Costs) • OpenTelemetry • Promptfoo / RAGAS (CI & Nightly)   │
└──────────────────────────────────────────────────────────────────────────────────────┘
```

## 2. Core Data Flows

### 2.1 Ingestion Pipeline (Write Path)
1. Client requests `POST /api/notebooks/:id/sources/presign` -> server verifies tenant ownership, quota, and extension -> returns short-lived R2 presigned PUT URL pointing to `quarantine/{tenantId}/{notebookId}/{sourceId}`.
2. Client uploads directly to R2 -> notifies `POST /api/notebooks/:id/sources/:sourceId/commit`.
3. API creates/updates `sources` row (`status = 'queued'`) and enqueues BullMQ job `{ tenantId, notebookId, sourceId }`.
4. Worker executes idempotent stages:
   - **Stage 1 (Security):** Magic-byte check + ClamAV scan (or SSRF-proxied fetch for URLs). Moves clean object to `verified/...` and deletes from `quarantine/`.
   - **Stage 2 (Extract):** Routes by source type to Docling/LlamaParse (PDF/DOCX), Firecrawl/Readability (URL), YouTube transcript extractor, or Deepgram (Audio). Emits normalized Markdown + structural page/bbox/timestamp metadata.
   - **Stage 3 (Sanitize):** Strips invisible Unicode/HTML/hidden PDF text layers and runs indirect prompt-injection screening.
   - **Stage 4 (Index):** Splits into heading-aware 500–800 token chunks (`~12%` overlap), assigns stable `chunk_code` (`S{sourceNum}-C{chunkNum}`), generates embeddings in batches, writes chunks + `sources.extracted_markdown` + updates `notebooks.total_tokens` atomically inside `withTenant()`.
   - **Stage 5 (Digest):** Fast-tier model generates source summary + 3 suggested questions; publishes status `ready` to Redis Pub/Sub -> forwarded via SSE to UI.

### 2.2 Grounded Chat Path (Read Path)
1. Client submits `{ message, activeSourceIds[], strictGrounding }` to `POST /api/notebooks/:id/chat`.
2. API validates auth, tenant RLS context, Redis rate limit, and tenant token quota.
3. `packages/ai` runs **Input Guard** (regex secret check + hosted injection/moderation classifier).
4. **Context Router** sums `token_count` across `activeSourceIds[]`:
   - **`< 200,000` tokens (Long-Context Cache Mode):** Builds a deterministic prefix (system prompt + sorted active sources wrapped in HMAC-derived XML delimiter tags with `[S#-C#]` markers). Leverages Gemini implicit/explicit caching or Anthropic/OpenAI prompt caching so multi-turn follow-ups achieve up to 90–95% input token discount with full cross-document synthesis.
   - **`>= 200,000` tokens (Hybrid RAG + Rerank Mode):** Fast model rewrites the user query with chat history -> Postgres executes Hybrid Search (`pgvector` HNSW cosine distance + `tsvector` `ts_rank_cd` merged via Reciprocal Rank Fusion) filtered to `activeSourceIds[]` -> top 60 candidates pass to Cross-Encoder Reranker -> top 25 chunks injected into prompt.
5. Model streams tokens through `createNotebookGuardrailMiddleware()` (`TransformStream` verifying `[S#-C#]` against `allowedChunkIds`, stripping Markdown exfiltration images, redacting secrets).
6. Server streams both text deltas and a `citationMap` metadata payload via Vercel AI SDK UI Message Stream; persists assistant message, verified citations, guardrail metadata, and `usage_ledger` row on stream finish.

### 2.3 Studio Artifacts & Audio Overview Path
1. Client posts `POST /api/notebooks/:id/artifacts` with `{ type, activeSourceIds[], instructions? }`.
2. API records `artifacts` row (`status = 'queued'`, `source_snapshot_ids = activeSourceIds`) and enqueues a `studio` worker job.
3. For text/graph artifacts (`study_guide`, `timeline`, `faq`, `mind_map`), worker calls flagship LLM with Zod structured output, persists `payload` JSONB, and notifies UI.
4. For `audio_overview`:
   - Flagship LLM generates dialogue script (`Array<{ speaker, text, sourceRefs }>`).
   - **Pre-TTS Faithfulness Gate** verifies claims against cited chunks; retries unsupported turns once.
   - Worker synthesizes dialogue lines via TTS provider (concurrency-capped at 4), merges segments with `350ms` turn pauses + FFmpeg `loudnorm` filter (`-16 LUFS`), uploads MP3 to R2 `audio/...`, deducts audio seconds in `usage_ledger`, and marks `ready`.

## 3. Failure Modes & Resilience Patterns

| Failure Scenario | Engineered Behavior |
|---|---|
| LLM primary provider 429/5xx | Circuit breaker in `packages/ai` fails over to secondary provider; degrades gracefully from Context Cache to Hybrid RAG if cache API fails. |
| Guardrail API latency spike / down | `800ms` AbortSignal timeout. **Ingestion:** fail-closed (retry job with backoff). **Chat:** configurable per tenant (`fail_closed` for enterprise, `fail_open_deterministic` falling back to regex/citation/exfil guards + alert). |
| Worker crash mid-ingestion | Every stage records `processing_stage` on `sources`; BullMQ retries with exponential backoff (max 3 attempts) before routing to DLQ; `source_chunks` uses `DELETE + INSERT` inside one DB transaction so partial chunks never leak. |
| Active sources toggled mid-chat | Cache key includes `sha256(sorted(sourceId:contentHash))`; changing checkboxes immediately routes to a fresh prefix/cache entry with zero stale bleed. |
| Large PDF OOM in parser | Worker enforces 50 MB / 500-page hard cap before parsing; delegates heavy OCR/layout parsing to external/sidecar Docling or LlamaParse API rather than in-process Node buffers. |
