# 13 — Phased Implementation Roadmap (AI Coding Agent Blueprint)

Execute these **8 phases in strict order**. Do not start Phase `N+1` until all Acceptance Criteria and Verification Commands for Phase `N` pass cleanly.

---

## Phase 1: Monorepo Bootstrap, Tooling & Local Infrastructure
**Specs to read:** `AGENTS.md`, `02-TECH-STACK-AND-CONVENTIONS.md`, `12-DEPLOYMENT-AND-RUNBOOK.md`
**Tasks:**
1. Initialize pnpm + Turborepo workspace (`apps/web`, `apps/worker`, `packages/db`, `packages/ai`, `packages/security`, `packages/shared`).
2. Configure `tsconfig.base.json`, ESLint flat config (with package-boundary rules), Prettier, and Vitest workspace.
3. Implement `packages/shared`: Zod `env.ts` loader, `AppError` hierarchy, shared domain types, and `extractDisplayCitations()`.
4. Create `infra/docker-compose.yml` (PostgreSQL 16 + `pgvector` with `db_migrator` & restricted `app_user` init SQL, Redis 7, MinIO, ClamAV, Smokescreen).
5. Copy scoped `AGENTS.md` files from `docs/agent-instructions/` into each workspace package.

**Verification Gate:**
`docker compose -f infra/docker-compose.yml up -d && pnpm typecheck && pnpm lint && pnpm test`

---

## Phase 2: Database Schema, PostgreSQL RLS & Hybrid Search Layer
**Specs to read:** `03-DATABASE-SCHEMA-AND-RLS.md`
**Tasks:**
1. Implement `packages/db/src/schema.ts` with all 8 tables (`tenants`, `notebooks`, `sources`, `source_chunks`, `context_caches`, `messages`, `artifacts`, `usage_ledger`) + HNSW and GIN indexes.
2. Create custom SQL migration `0001_extensions_and_rls.sql` enabling `vector`, `pgcrypto`, and `FORCE ROW LEVEL SECURITY` on all 7 tenant-scoped tables.
3. Implement `withTenant(tenantId, fn)` transaction helper and core repositories (`notebooksRepo`, `sourcesRepo`, `chunksRepo`, `messagesRepo`, `artifactsRepo`, `usageRepo`).
4. Implement `hybridSearchChunks()` using the RRF SQL query with `SET LOCAL hnsw.iterative_scan = strict_order`.
5. Write `packages/db/tests/rls-isolation.test.ts` verifying cross-tenant reads, writes, and vector searches return zero leakage under `app_user`.

**Verification Gate:**
`pnpm --filter @repo/db db:migrate && pnpm test:rls`

---

## Phase 3: Auth, Multi-Tenant API Scaffold & Direct R2 Presigned Uploads
**Specs to read:** `09-API-SPECIFICATION.md`, `04-INGESTION-PIPELINE.md`
**Tasks:**
1. Integrate Better Auth with Drizzle adapter and automatic personal/organization `tenantId` resolution in session middleware.
2. Implement `requireSession()` API helper + Redis sliding-window rate limiter + structured `pino` request logger.
3. Implement Notebook CRUD routes (`/api/notebooks`, `/api/notebooks/[id]`).
4. Implement R2/S3 client (`presignQuarantineUpload`, `copyQuarantineToVerified`, `presignReadUrl`, `deleteObject`) and source presign/commit/delete/file-url routes.
5. Implement `/api/notebooks/[id]/events` SSE endpoint backed by Redis Pub/Sub.

**Verification Gate:**
`pnpm typecheck && pnpm test` (including API auth + presign integration tests)

---

## Phase 4: Security Utilities & Hardened Ingestion Worker
**Specs to read:** `04-INGESTION-PIPELINE.md`, `08-GUARDRAILS-AND-SECURITY.md`
**Tasks:**
1. Implement `packages/security`:
   - `magic-bytes.ts`: validates PDF/DOCX/Audio headers.
   - `ssrf.ts`: URL validation, private/metadata CIDR blocker, Smokescreen proxy agent.
   - `clamav.ts`: streams buffers to `clamd` (with clean mock adapter for unit tests + EICAR test).
   - `sanitizer.ts`: strips BiDi/zero-width/Unicode Tag smuggling, HTML comments, hidden tags + hosted Document Injection Scanner adapter (Azure Prompt Shields / Lakera Guard).
2. Implement `apps/worker` BullMQ runtime + `ingestion` queue worker:
   - Parsers for PDF/DOCX (Docling/LlamaParse adapter + `pdf-parse` dev fallback), URL (Readability/Firecrawl), YouTube transcripts, Audio (Deepgram adapter), and raw Markdown/Notes.
   - Heading-aware chunker (`500–800` tokens, `~12%` overlap) preserving `pageNumber`, `startChar`, `endChar`, `timestampStart`, and `bbox`.
   - Batch embedder + atomic Postgres commit + context cache invalidation + fast-tier auto Source Summary + Redis Pub/Sub SSE notification.

**Verification Gate:**
`pnpm test` (SSRF, magic-bytes, Unicode smuggling, chunker, and end-to-end ingestion job test with sample PDF + Markdown)

---

## Phase 5: Dual-Mode Context Router, Tiered Models & 4-Boundary Guardrail Middleware
**Specs to read:** `05-CONTEXT-ROUTER-AND-RAG.md`, `06-CITATIONS-AND-SOURCE-VIEWER.md`, `08-GUARDRAILS-AND-SECURITY.md`, `docs/prompts/*`
**Tasks:**
1. Implement `packages/ai/src/models.ts`: tiered model registry (`fast`, `flagship`, `embedding`, `rerank`) + Redis circuit breaker + fallback routing.
2. Implement `packages/ai/src/context-router.ts`:
   - `< 200k` tokens: deterministic cache fingerprint, HMAC-derived XML isolation delimiters, prefix-stable prompt builder, provider caching options (Gemini/Anthropic/OpenAI).
   - `>= 200k` tokens: fast-tier query rewriter -> `hybridSearchChunks()` -> Cohere/BGE reranker adapter with RRF fallback.
3. Implement `packages/ai/src/middleware/guardrails.ts` using Vercel AI SDK `wrapLanguageModel`:
   - Input secret check + hosted input classifier with `800ms` timeout and configurable `fail_closed` / `fail_open_deterministic`.
   - Streaming `TransformStream` with `findSafeFlushBoundary()`, live `[S#-C#]` verification against `allowedChunkIds`, Markdown image exfiltration blocker, and secret redactor.
4. Implement `POST /api/notebooks/[id]/chat` streaming route (`createUIMessageStreamResponse`), persisting messages, verified citations, guardrail telemetry, and `usage_ledger`.

**Verification Gate:**
`pnpm test` (streaming guardrail unit tests, split-token tests, context-router `<200k` vs `>=200k` tests)

---

## Phase 6: Studio Artifacts, Note-to-Source Promotion & Audio Overview Pipeline
**Specs to read:** `07-STUDIO-ARTIFACTS-AND-AUDIO.md`, `docs/prompts/studio-artifacts-prompts.md`, `docs/prompts/audio-overview-script-prompt.md`
**Tasks:**
1. Implement Zod schemas in `packages/shared/src/artifact-schemas.ts` for `note`, `study_guide`, `timeline`, `faq`, `mind_map`, `audio_overview`.
2. Implement Artifact API routes (`POST/PATCH/DELETE`, `POST .../promote`, `GET .../audio-url`).
3. Implement `apps/worker` `studio` queue worker:
   - Structured JSON artifact generators (`study_guide`, `timeline`, `faq`, `mind_map`).
   - 3-stage `audio_overview` pipeline: two-host script generation -> Pre-TTS Faithfulness Verifier (+ single auto-rewrite if `< 0.90`) -> concurrency-capped multi-voice TTS adapter -> FFmpeg stitching + `loudnorm` -> R2 upload -> `usage_ledger` metering.

**Verification Gate:**
`pnpm test` (artifact schema validation, Note-to-Source promotion test, faithfulness gate retry test, FFmpeg stitch integration test with synthetic audio)

---

## Phase 7: 3-Pane Next.js Workspace UI & Interactive Citation Viewer
**Specs to read:** `10-FRONTEND-UX-SPEC.md`, `06-CITATIONS-AND-SOURCE-VIEWER.md`
**Tasks:**
1. Build resizable 3-pane workspace (`Sources | Chat | Studio`) with mobile drawer fallback and SSE `useNotebookEvents` hook.
2. Build Left Pane: Source list with status badges, Select All / individual checkboxes, `AddSourceModal` (direct R2 upload progress + URL/text), and `SourceViewer` (`pdfjs-dist` canvas with normalized `bbox` highlights, audio player seek, Markdown anchor scroll).
3. Build Center Pane: `SafeMarkdown` (`react-markdown` + `rehype-sanitize`, `<img>` disabled), `CitationBadge` hover previews & click-to-highlight, token mode indicator pill, `Save to Note` button.
4. Build Right Pane: Studio quick-generate cards, `AudioOverviewPlayer` (WaveSurfer.js + synced transcript), `MindMapModal` (`@xyflow/react`), `StudyGuide/Timeline/FAQ` viewers, and `NoteEditorDrawer` with `Convert to Source`.

**Verification Gate:**
`pnpm --filter @repo/web build && pnpm test:e2e` (Playwright flows for upload, grounded chat, citation click highlight, source toggle, and Note-to-Source)

---

## Phase 8: Observability, Promptfoo Red-Teaming, Grounding Evals & Deployment
**Specs to read:** `11-EVALS-TESTING-AND-OBSERVABILITY.md`, `12-DEPLOYMENT-AND-RUNBOOK.md`
**Tasks:**
1. Wire OpenTelemetry tracing + Langfuse LLM spans across `apps/web` and `apps/worker`.
2. Wire `evals/promptfoo.yaml` to local chat endpoint and add golden dataset (`evals/golden-dataset/`) with nightly faithfulness/citation-precision worker job.
3. Create production `infra/Dockerfile.web`, `infra/Dockerfile.worker`, and `.github/workflows/ci.yml`.
4. Run full Production Launch Checklist from `12-DEPLOYMENT-AND-RUNBOOK.md`.

**Verification Gate:**
`pnpm typecheck && pnpm lint && pnpm test && pnpm test:rls && pnpm eval:security`
