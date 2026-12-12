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
6. **Atomic Commits and Green Tree:**
   - Every commit MUST contain exactly one logical, self-contained change and pass the verification required by the Git protocol below.
   - NEVER commit directly to `main`, bypass Git hooks, or commit broken work in progress to a PR branch.

## 5. TypeScript & Code Style Standards

- **Strict TypeScript:** `strict: true`, `noUncheckedIndexedAccess: true`, `exactOptionalPropertyTypes: true`. No `any` (use `unknown` + Zod narrowing).
- **Module format:** ESM (`"type": "module"`), named exports preferred over default exports (except Next.js App Router conventions like `page.tsx`, `route.ts`, `layout.tsx`).
- **Validation:** Every API boundary, queue job payload, and LLM structured output MUST be validated with `zod`.
- **Naming:** `kebab-case.ts` for files, `PascalCase` for React components/types, `camelCase` for functions/variables, `UPPER_SNAKE_CASE` for env/constants.
- **Formatting:** Prettier + ESLint flat config. Run `pnpm lint` and `pnpm typecheck` before reporting completion.

## 6. Git Workflow & Atomic Commit Protocol

1. **Commit one logical change at a time.** Make each commit independently reviewable and reversible. A schema definition, a FORCE RLS migration, a single endpoint, or a bug fix can each be a commit. Include the supporting tests and files needed to keep that change working. Keep unrelated tasks, independent refactors, and formatting-only edits in separate commits from behavior changes.
2. **Keep every commit green.** Verify the change as staged with `pnpm typecheck`, `pnpm lint`, and the affected `pnpm test` suites. Run `pnpm test:rls` for RLS, tenant-scoped data access, or schema and query changes. Run `pnpm eval:security` for prompt, guardrail, or retrieval changes. Fix failures before committing and run the full task or phase gate before handoff. During initial project bootstrap, run the available checks and report any gates whose scripts or test infrastructure the roadmap has yet to introduce.
3. **Use Conventional Commits.** Write a header in the form `<type>(<scope>): <imperative summary>` with one required scope. Keep the entire header lowercase and at most 72 characters, with no trailing period.
   - Allowed types are `feat`, `fix`, `refactor`, `test`, `docs`, `chore`, `ci`, `perf`, `build`, and `revert`.
   - Allowed scopes are `web`, `worker`, `db`, `ai`, `security`, `shared`, `evals`, `infra`, `docs`, `deps`, and `repo`.
   - For non-trivial changes, add a concise body after a blank line explaining the motivation and any relevant trade-offs. For breaking schema or API changes, add a `BREAKING CHANGE:` footer describing the impact and migration path.
4. **Use short-lived branches and PRs.** Never commit directly to `main`. Create a focused branch per phase or task, such as `feat/phase-1-monorepo-setup`, `feat/db-rls-schema`, or `fix/ssrf-redirect-check`. Rebase cleanly onto the latest `main` before opening a PR and reverify affected checks after resolving conflicts. Use rebase merge to preserve multiple distinct changes. Use squash merge only when the PR is one logical change and the final commit message follows this protocol.
5. **Stage deliberately and protect history.** Inspect `git status` and `git diff` before staging. Stage explicit paths with `git add -- path/to/file` or selected hunks with `git add -p`. Never stage blindly with `git add -A` or `git add .`. Review `git diff --cached` and run `git diff --cached --check` before committing. Never commit secrets, API keys, real `.env` files, test dumps, or large binary artifacts. Never pass `--no-verify` to bypass hooks or force-push to `main`. Use `--force-with-lease` only after rebasing your private feature branch.

## 7. Agent Execution Protocol

When assigned a milestone from `docs/13-IMPLEMENTATION-ROADMAP.md`:

1. Read the referenced spec docs in `docs/` first.
2. Check package-local `AGENTS.md` files before editing inside that workspace.
3. Implement cleanly with complete types, error handling, and unit/integration tests.
4. Do NOT leave `TODO` placeholders in security-critical paths (RLS, SSRF, sanitization, citation validation).
5. Verify and commit each logical task or sub-step as it passes the checks in the Git protocol.
6. Run the full phase verification gate and the applicable repository quality gates before finishing. Fix all failures before starting the next phase.
