# 12 — Deployment, Infrastructure & Production Runbook

## 1. Local Development Stack (`infra/docker-compose.yml`)

The AI agent should create `infra/docker-compose.yml` running:
- `postgres`: `pgvector/pgvector:pg16` (port `5432`) with init script creating non-superuser `app_user` and `db_migrator`.
- `redis`: `redis:7-alpine` (port `6379`) with AOF enabled.
- `minio`: S3/R2-compatible local object store (ports `9000`, `9001`) auto-creating bucket `notebook-studio-dev`.
- `clamav`: `clamav/clamav:stable` (port `3310`, optional profile `security` for fast local iteration, mandatory in staging/prod).
- `smokescreen`: SSRF-safe egress proxy (port `4750`) denying all RFC1918/link-local/metadata IPs.

## 2. Production Deployment Architecture

| Component | Recommended Host | Container / Scaling Notes |
|---|---|---|
| `apps/web` | Vercel or AWS ECS Fargate | Stateless; horizontal autoscale on CPU/concurrency; supports long-lived SSE streams |
| `apps/worker` | AWS ECS Fargate / Fly.io | Docker image based on `node:22-bookworm-slim` + `ffmpeg` installed; separate worker pools for `ingestion` and `studio` queues |
| `clamav` + `smokescreen` | Private VPC sidecars | Accessible only from `apps/worker` private subnet; never exposed publicly |
| PostgreSQL 16 + `pgvector` | Neon / AWS RDS + RDS Proxy | Enable SSL (`sslmode=require`), automated PITR backups, connection pooling in transaction mode (safe with `set_config(..., true)`) |
| Redis | Upstash / AWS ElastiCache | Separate logical DBs or prefixes for BullMQ vs rate limits vs pub/sub |
| Object Storage | Cloudflare R2 | Private bucket; lifecycle rule auto-deletes `quarantine/*` objects older than 24h |

## 3. Worker Dockerfile Blueprint (`infra/Dockerfile.worker`)

```dockerfile
FROM node:22-bookworm-slim AS base
RUN apt-get update && apt-get install -y --no-install-recommends ffmpeg ca-certificates \
  && rm -rf /var/lib/apt/lists/*
RUN corepack enable && corepack prepare pnpm@10 --activate

FROM base AS build
WORKDIR /app
COPY . .
RUN pnpm install --frozen-lockfile
RUN pnpm turbo run build --filter=@repo/worker...

FROM base AS runtime
WORKDIR /app
ENV NODE_ENV=production
USER node
COPY --from=build --chown=node:node /app .
CMD ["node", "apps/worker/dist/index.js"]
```

## 4. CI/CD Pipeline (`.github/workflows/ci.yml`)

1. **PR Checks (Required):**
   - `pnpm install --frozen-lockfile`
   - `pnpm typecheck`
   - `pnpm lint`
   - `pnpm test` (unit tests)
   - `pnpm test:rls` (against ephemeral `pgvector/pgvector:pg16` GitHub Service container)
   - `pnpm eval:security` (Promptfoo injection/exfil/citation suite on PRs modifying `packages/ai` or `docs/prompts`)
2. **Release Pipeline (`main`):**
   - Run `drizzle-kit migrate` using `DATABASE_MIGRATOR_URL`.
   - Build & push worker image; deploy `apps/web` and `apps/worker` with rolling health checks (`/api/health`).

## 5. Production Launch Checklist

- [ ] `app_user` verified NOT to have `SUPERUSER` or `BYPASSRLS` in production Postgres.
- [ ] `pnpm test:rls` passes 100% in CI.
- [ ] R2 bucket public access disabled; CORS locked strictly to app origin; 24h lifecycle purge active on `quarantine/`.
- [ ] Smokescreen egress proxy verified to reject `http://169.254.169.254/latest/meta-data/` and `http://127.0.0.1:5432`.
- [ ] ClamAV verified to reject the EICAR test signature.
- [ ] Guardrail alerts wired to PagerDuty/Slack for classifier outage or spike in `GUARDRAIL_BLOCKED` / `strippedInvalidCitations`.
- [ ] Monthly token & audio quotas enforced in Redis + `usage_ledger`.
- [ ] Nightly RAGAS grounding eval cron enabled and posting scores to Langfuse.

## 6. Incident Runbook (Quick Actions)

- **LLM Provider Outage:** Set `AI_FORCE_FALLBACK_PROVIDER=openai` (or `anthropic`) in runtime env to bypass tripped primary provider immediately.
- **Poisoned Source Discovered:** Query `sources` by `content_hash` or `id`, set `quarantined = true` on its chunks, delete cached rows in `context_caches`, and trigger `DELETE /api/notebooks/:id/sources/:sourceId`.
- **BullMQ Queue Backlog:** Scale `apps/worker` replicas independently for `ingestion` vs `studio` queues; inspect DLQ jobs in Bull Board (internal admin route behind VPN/SSO).
