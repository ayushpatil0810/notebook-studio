# AGENTS.md — Notebook Studio Engineering Guide

This file is the authoritative instruction set for AI Coding Agents working on **Notebook Studio** (a production-grade, multi-tenant TypeScript NotebookLM clone). Always read this file and the relevant spec in `docs/` before modifying code.

## 1. Project Summary

Notebook Studio is a pnpm + Turborepo TypeScript monorepo delivering:
- Multi-format source ingestion (PDF, DOCX, Web URLs, YouTube, Audio, Markdown, promoted Notes) with layout metadata and bounding boxes.
- Dual-mode context orchestration: **Long-Context Caching (`<200k` active tokens)** vs **Hybrid RAG (`pgvector` + `tsvector` RRF) + Cross-Encoder Reranker (`>=200k` active tokens)**.
- Strictly grounded chat with clickable inline citations (`[S1-C4]`) resolving to exact PDF page highlights or audio timestamps.
- Studio Artifacts (Study Guides, Timelines, FAQs, Mind Maps, Notes, Note-to-Source promotion) and two-host **Audio Overviews** with a pre-TTS faithfulness gate.
- 4-boundary defense-in-depth guardrails and strict PostgreSQL Row-Level Security (RLS) multi-tenancy.

## 2. Repository Structure

```text
notebook-studio/
├── apps/
│   ├── web/            # Next.js 16.5+ App Router UI & API routes
│   └── worker/         # Long-running Node 22 workers (ingestion, studio, audio, evals)
├── packages/
│   ├── db/             # Drizzle ORM schema, SQL migrations, RLS helpers, hybrid RRF queries
│   ├── ai/             # Context router, cache manager, wrapLanguageModel guardrails, prompts
│   ├── security/       # Magic-byte check, Unicode/HTML sanitizer, SSRF guard, ClamAV client
│   └── shared/         # Zod schemas, domain types, citation parser, env validation
├── evals/              # Promptfoo red-team & RAG grounding evaluation suites
├── infra/              # Dockerfiles, docker-compose.yml (PG16+pgvector, Redis, ClamAV, Smokescreen)
└── docs/               # Authoritative architecture & implementation specifications
```

## 3. Setup & Verification Commands

Run commands from the repository root using `pnpm`:

```bash
# Install dependencies
pnpm install

# Local infrastructure (PostgreSQL 16 + pgvector, Redis, MinIO/R2-local, ClamAV, Smokescreen)
docker compose -f infra/docker-compose.yml up -d

# Database migrations & RLS setup
pnpm --filter @repo/db db:migrate
pnpm --filter @repo/db db:verify-rls

# Development servers
pnpm dev

# Quality gates (MUST pass before finishing any task)
pnpm typecheck
pnpm lint
pnpm test
pnpm test:rls          # Verifies zero cross-tenant data leakage

# Security & grounding evals (when touching prompts, guardrails, or retrieval)
pnpm eval:security
```

## 4. Non-Negotiable Engineering Invariants

**NEVER violate these rules under any circumstance:**

1. **Tenant Isolation (RLS Mandatory):**
   - EVERY query in `apps/web` and `apps/worker` against tenant-scoped tables MUST execute inside `withTenant(tenantId, async (tx) => ...)`.
   - NEVER use a PostgreSQL superuser or `BYPASSRLS` role for runtime app/worker connections.
   - NEVER bypass `source_id = ANY(activeSourceIds)` filtering during chat or artifact generation.
2. **Untrusted Data Isolation:**
   - Treat ALL uploaded documents, scraped web pages, transcripts, and LLM outputs as untrusted.
   - ALWAYS wrap source content in randomized/HMAC-derived XML delimiter tags (e.g., `<src_<8hex> id="S1">...</src_<8hex>>`).
   - NEVER enable external `<img>` tags or `javascript:` URLs in the chat Markdown renderer (prevents Markdown image data exfiltration).
   - NEVER attach side-effect tools (emails, webhooks, shell execution) to LLM calls consuming untrusted notebook sources.
3. **SSRF & Upload Safety:**
   - NEVER fetch user-supplied URLs directly from `apps/web` or without the SSRF-safe egress proxy / IP-pinning validator in `@repo/security`.
   - ALWAYS validate uploaded files by magic bytes (never trust client `Content-Type` or file extension) and scan via ClamAV before marking ready.
4. **Citation Verification:**
   - Every streaming LLM response MUST pass through `createNotebookGuardrailMiddleware()` in `@repo/ai`.
   - Any `[S#-C#]` citation emitted by the model that is not present in `allowedChunkIds` MUST be stripped before reaching the client.
5. **No Secrets or Silent Failures:**
   - Validate all environment variables at startup via `@repo/shared/env` (Zod).
   - NEVER log raw API keys, JWTs, or full private user documents to stdout/telemetry; log redacted hashes and metadata only.
   - Do not swallow errors in empty `catch {}` blocks; return typed domain errors (`AppError`) or rethrow to trigger worker retries.

## 5. TypeScript & Code Style Standards

- **Strict TypeScript:** `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`. No `any` (use `unknown` + Zod narrowing).
- **Module format:** ESM (`"type": "module"`), named exports preferred over default exports (except Next.js App Router conventions like `page.tsx`, `route.ts`, `layout.tsx`).
- **Validation:** Every API boundary, queue job payload, and LLM structured output MUST be validated with `zod`.
- **Naming:** `kebab-case.ts` for files, `PascalCase` for React components/types, `camelCase` for functions/variables, `UPPER_SNAKE_CASE` for env/constants.
- **Formatting:** Prettier + ESLint flat config. Run `pnpm lint` and `pnpm typecheck` before reporting completion.

## 6. Agent Execution Protocol

When assigned a milestone from `docs/13-IMPLEMENTATION-ROADMAP.md`:
1. Read the referenced spec docs in `docs/` first.
2. Check package-local `AGENTS.md` files before editing inside that workspace.
3. Implement cleanly with complete types, error handling, and unit/integration tests.
4. Do NOT leave `TODO` placeholders in security-critical paths (RLS, SSRF, sanitization, citation validation).
5. Run `pnpm typecheck && pnpm lint && pnpm test` and fix all failures before finishing.
