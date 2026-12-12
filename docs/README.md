# Notebook Studio — Complete Engineering Documentation Package

This documentation package contains everything an **AI Coding Agent** (Claude Code, Gemini CLI, Codex, Cursor, Windsurf, GitHub Copilot, OpenCode, Devin) or engineering team needs to build a production-grade, multi-tenant **NotebookLM-equivalent platform in TypeScript**.

## How to Use With Your AI Coding Agent

1. Extract `docs.zip` into the root of your new repository.
2. Keep the [engineering guide](../AGENTS.md) and [Claude pointer](../CLAUDE.md) at the repository root. Follow the [documentation guide](./AGENTS.md) when editing files under `docs/`.
3. Once your Turborepo monorepo is scaffolded (Phase 1), copy the scoped agent files into their corresponding packages:
   - `docs/agent-instructions/web-AGENTS.md` -> `apps/web/AGENTS.md`
   - `docs/agent-instructions/worker-AGENTS.md` -> `apps/worker/AGENTS.md`
   - `docs/agent-instructions/db-AGENTS.md` -> `packages/db/AGENTS.md`
   - `docs/agent-instructions/ai-AGENTS.md` -> `packages/ai/AGENTS.md`
4. Copy `docs/schemas/env.example` to `.env.example` and `docs/schemas/promptfoo.yaml` to `evals/promptfoo.yaml`.
5. Instruct your AI coding agent:
   > *"Read `AGENTS.md`, `docs/01-ARCHITECTURE.md`, and `docs/13-IMPLEMENTATION-ROADMAP.md`. Execute Phase 1 completely, run all verification commands until green, and stop for review before Phase 2."*

## Document Map

| File | Purpose |
|---|---|
| `../AGENTS.md` | Repository engineering guide, security invariants, Git protocol, and verification commands |
| `AGENTS.md` | Scoped instructions for documentation changes |
| `../CLAUDE.md` | Compatibility pointer to the repository engineering guide |
| `00-PROJECT-OVERVIEW.md` | Product vision, functional requirements, user journeys, SLAs, and explicit non-goals |
| `01-ARCHITECTURE.md` | Five-plane system architecture, data flows, monorepo layout, failure modes, and infrastructure map |
| `02-TECH-STACK-AND-CONVENTIONS.md` | Exact package versions (2026), TypeScript strict config, error handling, and coding conventions |
| `03-DATABASE-SCHEMA-AND-RLS.md` | Complete Drizzle ORM schema, PostgreSQL 16 + `pgvector` HNSW + `tsvector` GIN indexes, RLS policies, and Hybrid RRF SQL |
| `04-INGESTION-PIPELINE.md` | Quarantine uploads, SSRF-safe URL fetching, ClamAV malware scanning, layout extraction, injection sanitization, chunking |
| `05-CONTEXT-ROUTER-AND-RAG.md` | Dual-mode router (`<200k` prefix-stable Context Caching vs `>200k` Hybrid RAG + Reranker) and tiered model routing |
| `06-CITATIONS-AND-SOURCE-VIEWER.md` | Span-level `[S#-C#]` citation protocol, streaming parser, PDF.js bounding-box highlights, and audio seek |
| `07-STUDIO-ARTIFACTS-AND-AUDIO.md` | Study Guides, Timelines, FAQs, Mind Maps, Notes, Note-to-Source promotion, and 3-stage Audio Overview pipeline |
| `08-GUARDRAILS-AND-SECURITY.md` | 4-boundary defense-in-depth guardrails, `wrapLanguageModel` middleware, indirect injection & exfiltration prevention |
| `09-API-SPECIFICATION.md` | REST & SSE/streaming endpoints, Zod request/response contracts, error envelopes, and rate limits |
| `10-FRONTEND-UX-SPEC.md` | 3-pane NotebookLM workspace UX, React component tree, state synchronization, and safe Markdown rendering |
| `11-EVALS-TESTING-AND-OBSERVABILITY.md` | Vitest unit/RLS isolation tests, Playwright E2E, Promptfoo CI red-teaming, RAGAS/judge grounding evals, Langfuse/OTel |
| `12-DEPLOYMENT-AND-RUNBOOK.md` | Dockerfiles, ClamAV & Smokescreen sidecars, GitHub Actions CI/CD, launch checklist, and incident runbook |
| `13-IMPLEMENTATION-ROADMAP.md` | 8-phase execution blueprint with atomic tasks, target files, acceptance criteria, and verification gates |
| `prompts/*` | Production-ready LLM system prompts (grounded chat, query rewriter, studio artifacts, audio script & verifier, summaries) |
| `schemas/*` | Complete `.env.example` and `promptfoo.yaml` CI red-team/grounding suite |
| `agent-instructions/*` | Scoped `AGENTS.md` files for `apps/web`, `apps/worker`, `packages/db`, and `packages/ai` |
