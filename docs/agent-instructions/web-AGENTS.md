# AGENTS.md — `apps/web` (Next.js 16.5+ App Router)

## Scope
Frontend 3-pane workspace UI and authenticated API route handlers.

## Rules
1. **Auth & Tenant Scoping:** Every route handler MUST resolve `{ userId, tenantId }` via `requireSession()` and execute DB queries inside `withTenant(tenantId, ...)`. Never trust `tenantId` from request payloads.
2. **No Heavy Work in Route Handlers:** Never parse PDFs, run FFmpeg, or fetch arbitrary user URLs inside `apps/web`. Always enqueue BullMQ jobs to `apps/worker`.
3. **Safe Output Rendering:** All LLM chat output MUST render via `components/chat/safe-markdown.tsx` (`rehype-sanitize` + `img` disabled + `#cite-*` badge interception). Never use `dangerouslySetInnerHTML` on LLM or extracted document content.
4. **Streaming:** Use Vercel AI SDK `createUIMessageStreamResponse` for `/api/notebooks/[id]/chat` and Redis Pub/Sub SSE for `/api/notebooks/[id]/events`.
5. **Verification:** Run `pnpm --filter @repo/web typecheck && pnpm --filter @repo/web lint && pnpm --filter @repo/web test`.
6. **Git commits.** Use the `web` Conventional Commit scope (`<type>(web): <imperative summary>`). Keep each commit atomic and pass the workspace checks above and the repository's green-tree checks before committing.
