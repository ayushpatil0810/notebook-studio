# 13 — Phased Implementation Roadmap (AI Coding Agent Blueprint)

Execute these **8 phases in strict order**. Do not start Phase `N+1` until all Acceptance Criteria and Verification Commands for Phase `N` pass cleanly.

Use the [repository Git protocol](../AGENTS.md#6-git-workflow--atomic-commit-protocol) in every phase. Commit each independently verifiable task or sub-step as soon as it passes `pnpm typecheck`, `pnpm lint`, the affected `pnpm test` suites, and any applicable domain checks. The checkpoints below are examples. Split the remaining tasks into commits using the same rule. The phase verification gate runs after the incremental commits and before work begins on the next phase.

---

## Phase 1: Monorepo Bootstrap, Tooling & Local Infrastructure

**Specs to read:** `AGENTS.md`, `02-TECH-STACK-AND-CONVENTIONS.md`, `12-DEPLOYMENT-AND-RUNBOOK.md`

**Tasks:**
1. Initialize pnpm + Turborepo workspace (`apps/web`, `apps/worker`, `packages/db`, `packages/ai`, `packages/security`, `packages/shared`).
2. Configure `tsconfig.base.json`, ESLint flat config (with package-boundary rules), Prettier, and Vitest workspace.
3. Implement `packages/shared`: Zod `env.ts` loader, `AppError` hierarchy, shared domain types, and `extractDisplayCitations()`.
4. Create `infra/docker-compose.yml` (PostgreSQL 16 + `pgvector` with `db_migrator` & restricted `app_user` init SQL, Redis 7, MinIO, ClamAV, Smokescreen).
5. Copy scoped `AGENTS.md` files from `docs/agent-instructions/` into each workspace package.

**Commit Plan.** Add `.gitignore` during bootstrap for local env files, dependencies, build output, test dumps, and generated artifacts. Keep placeholder-only env templates trackable. Wire Husky, lint-staged, commitlint, and gitleaks as soon as their prerequisites are in place. Add the initial PR jobs in `.github/workflows/ci.yml` and require them on `main` before merging subsequent work. Follow the [Git tooling conventions](./02-TECH-STACK-AND-CONVENTIONS.md#5-git--commit-tooling) and [CI runbook](./12-DEPLOYMENT-AND-RUNBOOK.md#4-cicd-pipeline-githubworkflowsciyml). Verify a valid commit header passes and an invalid header fails, and verify secret scanning with a synthetic test fixture kept outside the committed files.

**Atomic Commit Checkpoints**

- `chore(repo): scaffold the pnpm and turborepo workspace` establishes the workspace and ignores local outputs.
- `chore(repo): enforce staged checks and commit messages` adds the local hooks and their tool configuration.
- `ci(repo): require git and workspace checks on pull requests` establishes the initial PR gates.
- `feat(infra): add local development services` adds the Compose stack and service initialization.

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
5. Write `packages/db/tests/rls-isolation.test.ts` verifying cross-tenant reads, writes, and vector searches return zero leakage under `app_user`. Add `pnpm test:rls` to the PR workflow and require it on `main`.

**Atomic Commit Checkpoints**

- `feat(db): define drizzle tables and search indexes` adds schema definitions and indexes. A migration that makes tenant tables available to the runtime role must include FORCE RLS and the applicable policies.
- `feat(db): add extensions and force rls policies` enables the required extensions and applies the tenant isolation migration.
- `feat(db): scope database transactions to a tenant` adds `withTenant()` and its focused isolation tests. Commit each repository independently as it becomes usable.
- `feat(db): add tenant-scoped hybrid search` adds the RRF query with tests for tenant and active-source filtering.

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

**Atomic Commit Checkpoints**

- `feat(web): resolve tenant membership in auth sessions` integrates Better Auth and verifies session tenant resolution.
- `feat(web): list notebooks for the current tenant` adds the authenticated list endpoint and its isolation tests.
- `feat(web): presign source uploads to quarantine` adds the upload presign endpoint with its required R2 helper and tests.
- `feat(web): stream notebook events over sse` adds the authenticated event stream and its Redis subscription lifecycle.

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

**Atomic Commit Checkpoints**

- `feat(security): validate upload magic bytes` adds header validation and format-specific tests.
- `feat(security): validate ingestion urls for safe egress` adds the URL validation and proxy path with its tests.
- `feat(security): add clamd scanning for uploaded files` adds the scanner adapter and verifies its failure handling.
- `feat(worker): ingest markdown sources from the queue` adds a verified Markdown ingestion path through the worker.

**Verification Gate:**
`pnpm typecheck`, `pnpm lint`, and `WORKER_INTEGRATION=1 pnpm test` (SSRF CIDR and redirect blocking, magic-byte verification, ClamAV and EICAR scanning, Unicode and injection sanitization, heading-aware chunking, and live PDF and Markdown ingestion). Start the [local ingestion services](../README.md#ingestion-worker-and-live-tests) before running the live suite. Run `pnpm test:rls` for the tenant-scoped indexing changes.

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
4. Implement `POST /api/notebooks/[id]/chat` streaming route (`createUIMessageStreamResponse`), persisting messages, verified citations, guardrail telemetry, and `usage_ledger`. Use `docs/schemas/promptfoo.yaml` as the template for `evals/promptfoo.yaml`, wire it to the chat endpoint, and add `pnpm eval:security` to the applicable PR checks.

**Atomic Commit Checkpoints**

- `feat(ai): build the cached long-context prompt` adds the deterministic cache prefix and source isolation with focused tests.
- `feat(ai): route large contexts through hybrid retrieval` adds query rewriting and reranking with an RRF fallback.
- `feat(ai): verify citations in streamed model output` adds citation filtering with tests for split stream boundaries.
- `feat(web): stream guarded notebook chat responses` adds the chat endpoint with the guardrail middleware and endpoint verification.

**Verification Gate:**
`pnpm test && pnpm eval:security` (streaming guardrail, split-token, context-router, and chat security checks)

---

## Phase 6: Studio Artifacts, Note-to-Source Promotion & Audio Overview Pipeline

**Specs to read:** `07-STUDIO-ARTIFACTS-AND-AUDIO.md`, `docs/prompts/studio-artifacts-prompts.md`, `docs/prompts/audio-overview-script-prompt.md`

**Tasks:**
1. Implement Zod schemas in `packages/shared/src/artifact-schemas.ts` for `note`, `study_guide`, `timeline`, `faq`, `mind_map`, `audio_overview`.
2. Implement Artifact API routes (`POST/PATCH/DELETE`, `POST .../promote`, `GET .../audio-url`).
3. Implement `apps/worker` `studio` queue worker:
   - Structured JSON artifact generators (`study_guide`, `timeline`, `faq`, `mind_map`).
   - 3-stage `audio_overview` pipeline: two-host script generation -> Pre-TTS Faithfulness Verifier (+ single auto-rewrite if `< 0.90`) -> concurrency-capped multi-voice TTS adapter -> FFmpeg stitching + `loudnorm` -> R2 upload -> `usage_ledger` metering.

**Atomic Commit Checkpoints**

- `feat(shared): define studio artifact schemas` adds the structured contracts with validation tests.
- `feat(web): promote a note to a notebook source` adds the promotion endpoint and its tenant-scoped integration test.
- `feat(worker): generate structured faqs from notebook sources` adds one artifact generator with tests for its output contract.
- `feat(worker): enforce pre-tts audio script verification` adds the faithfulness gate and verifies that failed scripts cannot reach synthesis.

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

**Atomic Commit Checkpoints**

- `feat(web): add the responsive three-pane workspace` introduces the workspace layout and mobile drawer.
- `feat(web): render chat output with safe markdown` adds the guarded Markdown renderer and verifies unsafe content stays blocked.
- `feat(web): highlight cited passages in the pdf viewer` connects verified citations to PDF page coordinates.
- `feat(web): sync audio overview playback with transcripts` adds the player and transcript synchronization.

**Verification Gate:**
`pnpm --filter @repo/web build && pnpm test:e2e` (Playwright flows for upload, grounded chat, citation click highlight, source toggle, and Note-to-Source)

---

## Phase 8: Observability, Promptfoo Red-Teaming, Grounding Evals & Deployment

**Specs to read:** `11-EVALS-TESTING-AND-OBSERVABILITY.md`, `12-DEPLOYMENT-AND-RUNBOOK.md`

**Tasks:**
1. Wire OpenTelemetry tracing + Langfuse LLM spans across `apps/web` and `apps/worker`.
2. Expand `evals/promptfoo.yaml` and add the golden dataset (`evals/golden-dataset/`) with a nightly faithfulness and citation-precision worker job.
3. Create production `infra/Dockerfile.web` and `infra/Dockerfile.worker`. Extend `.github/workflows/ci.yml` with the production release and grounding eval jobs.
4. Run full Production Launch Checklist from `12-DEPLOYMENT-AND-RUNBOOK.md`.

**Atomic Commit Checkpoints**

- `feat(web): trace authenticated api requests` adds request tracing for the web app.
- `test(evals): add golden citation precision cases` adds evaluation cases with expected citation results.
- `build(infra): package the production worker image` adds the worker Dockerfile and verifies that the image builds.
- `ci(infra): deploy the worker from main` adds the worker release job with its health checks.

**Verification Gate:**
`pnpm typecheck && pnpm lint && pnpm test && pnpm test:rls && pnpm eval:security`
