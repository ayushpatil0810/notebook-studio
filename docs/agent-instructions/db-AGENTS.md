# AGENTS.md — `packages/db` (Drizzle ORM + PostgreSQL 16 + pgvector)

## Scope
Database schema, migrations, Row-Level Security policies, and hybrid search SQL queries.

## Rules
1. **Mandatory Tenant Column & RLS:** Any new table storing user/notebook data MUST include `tenant_id uuid NOT NULL` and be added to the `FORCE ROW LEVEL SECURITY` policy migration.
2. **Transaction-Scoped Config:** Always use `set_config('app.current_tenant_id', tenantId, true)` (transaction-local) inside `withTenant()` for PgBouncer compatibility.
3. **Vector + FTS Indexes:** Maintain HNSW (`vector_cosine_ops`) on `source_chunks.embedding` and GIN on `source_chunks.fts`. Use `SET LOCAL hnsw.iterative_scan = strict_order;` on filtered vector searches.
4. **Verification:** Every schema or query change MUST pass `pnpm --filter @repo/db db:migrate && pnpm test:rls`.
5. **Git commits.** Use the `db` Conventional Commit scope (`<type>(db): <imperative summary>`). Keep each commit atomic and pass the repository's green-tree checks and the applicable migration and RLS checks before committing.
