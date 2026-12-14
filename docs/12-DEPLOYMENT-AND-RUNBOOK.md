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
   - `commitlint` checks every commit introduced by the PR using the [root commitlint rules](./02-TECH-STACK-AND-CONVENTIONS.md#5-git--commit-tooling). Fetch PR base and head history with `fetch-depth: 0` and run `pnpm exec commitlint --from "$BASE_SHA" --to "$HEAD_SHA"` with the pull request's base and head SHAs.
   - `gitleaks` scans the same history with `gitleaks git --redact --log-opts="$BASE_SHA..$HEAD_SHA"`. Scan each introduced commit so a credential added and later removed still fails CI. Treat scanner errors as failures. [Gitleaks Git history scanning](https://github.com/gitleaks/gitleaks#git)
   - `pnpm typecheck`
   - `pnpm lint`
   - `pnpm test` (unit tests)
   - `pnpm test:rls` (against ephemeral `pgvector/pgvector:pg16` GitHub Service container)
   - `WORKER_INTEGRATION=1 pnpm test` (live PDF and Markdown ingestion and ClamAV EICAR checks with local Compose services)
   - `pnpm eval:security` (Promptfoo injection, exfiltration, and citation checks on PRs modifying prompts, guardrails, or retrieval, including relevant changes in `packages/ai`, `packages/db`, and `docs/prompts`)
2. **Release Pipeline (`main`):**
   - Run `drizzle-kit migrate` using `DATABASE_MIGRATOR_URL`.
   - Build & push worker image; deploy `apps/web` and `apps/worker` with rolling health checks (`/api/health`).

Start the PR workflow in Phase 1 with the Git checks and workspace typecheck, lint, and test jobs. Add the RLS job as a required check when Phase 2 introduces the isolation suite. Require the ingestion integration job from Phase 4. Add the security eval check with the chat harness in Phase 5 and extend the workflow for production deployment and grounding evaluations in Phase 8.

### Release configuration

The CI workflow builds and runs both production images against ephemeral services. It verifies readiness, the container user, the web PDF worker, and the worker's FFmpeg and golden dataset. Release jobs use the same Dockerfiles. They push both images to ECR, apply migrations with the dedicated database role, and roll out separate ingestion and Studio services before updating the web service by image digest.

- Create a GitHub `production` environment that only allows `main` and requires a release reviewer. Keep the repository variable `PRODUCTION_RELEASE_ENABLED` unset until sign-off.
- Configure the production environment variable `AWS_RELEASE_ROLE_ARN` for GitHub OIDC. Scope its trust policy to the repository's production environment. Set `AWS_REGION`, `ECS_CLUSTER`, `ECS_WEB_SERVICE`, `ECS_INGESTION_SERVICE`, `ECS_STUDIO_SERVICE`, `ECS_WEB_CONTAINER`, `ECS_WORKER_CONTAINER`, `ECR_WEB_REPOSITORY`, `ECR_WORKER_REPOSITORY`, and `PRODUCTION_APP_URL`.
- Set the `DATABASE_MIGRATOR_URL` environment secret to the TLS-enabled migrator endpoint. Use the repository variable `PRODUCTION_RUNNER_LABEL` to select an approved runner with private network access when the database is private. Keep the web and worker runtime credentials in ECS task secrets. Give each ECS service a running task and enable rolling deployment with the circuit breaker and rollback. The workflow adds container health checks to the task definitions and verifies that the new revisions became primary. Configure the web load balancer to check `/api/health`. [Amazon ECS container health checks](https://docs.aws.amazon.com/AmazonECS/latest/APIReference/API_HealthCheck.html)
- Configure a separate GitHub `grounding` environment with the required model API keys and both Langfuse keys. Set `LANGFUSE_BASE_URL` for non-default regions. Match `AI_MODEL_FLAGSHIP` and its fallback to the release models, and set `GROUNDING_JUDGE_MODEL` to the independently chosen judge. The schedule starts at 02:17 UTC daily and requires the Promptfoo gate. To use BullMQ scheduling, set `GROUNDING_SCHEDULE_OWNER=worker` in the repository variables and run the dedicated `WORKER_POOL=evals` pool with `GROUNDING_EVAL_ENABLED=true`.
- Set `OTEL_EXPORTER_OTLP_ENDPOINT` to the OTLP/HTTP collector base URL and configure both Langfuse keys per instrumented service. Supply model prices in USD per million tokens through `AI_MODEL_PRICES_PER_MILLION`. Each `provider:model` entry has `input`, `cachedInput`, and `output` rates. Langfuse can apply its own model pricing when a local rate is absent. [Langfuse OpenTelemetry ingestion](https://langfuse.com/integrations/native/opentelemetry)

### Branch protection for `main`

- Require a pull request before merging and enforce the protection for administrators. Block direct pushes and disable force-pushes to `main`.
- Require passing PR status checks for commitlint, gitleaks, typecheck, lint, and unit tests. Require `pnpm test:rls` as soon as the isolation suite is available in Phase 2. Require the branch to be up to date with `main` before merging. Keep applicable security evals in the required CI gate.
- Require linear history. Enable rebase and squash merging and disable merge commits. Use rebase merge for PRs with multiple distinct changes. Use squash merge only for a PR that represents one logical change, and check its final commit message against the [repository Git protocol](../AGENTS.md#6-git-workflow--atomic-commit-protocol). [GitHub branch protection settings](https://docs.github.com/en/repositories/configuring-branches-and-merges-in-your-repository/managing-protected-branches/about-protected-branches)

## 5. Production Launch Checklist

- [ ] `app_user` verified NOT to have `SUPERUSER` or `BYPASSRLS` in production Postgres.
- [ ] `pnpm test:rls` passes 100% in CI.
- [ ] R2 bucket public access disabled; CORS locked strictly to app origin; 24h lifecycle purge active on `quarantine/`.
- [ ] Smokescreen egress proxy verified to reject `http://169.254.169.254/latest/meta-data/` and `http://127.0.0.1:5432`.
- [ ] ClamAV verified to reject the EICAR test signature.
- [ ] Guardrail alerts wired to PagerDuty/Slack for classifier outage or spike in `GUARDRAIL_BLOCKED` / `strippedInvalidCitations`.
- [ ] Monthly token & audio quotas enforced in Redis + `usage_ledger`.
- [ ] Nightly RAGAS grounding eval cron enabled and posting scores to Langfuse.

### Phase 8 launch evidence

The local checks below used Compose services and synthetic notebook data. The production checklist stays open until the hosted evidence is recorded.

| Launch check | Phase 8 evidence | Production evidence required |
| --- | --- | --- |
| Restricted Postgres role | Local `app_user` had `rolsuper=false`, `rolbypassrls=false`, and no membership in `db_migrator`. | Run the same role query through a production read-only connection. |
| RLS CI gate | All 20 local isolation and repository integration tests passed against Postgres 16 and pgvector. | Record the successful `rls` check for the release SHA. |
| Private R2 bucket | The local storage integration tests passed against an S3-compatible fixture. | Confirm public development access is disabled and no public custom domains are connected. Inspect CORS for the exact app origin and verify an enabled expiration rule for `quarantine/` at 24 hours. Check a disallowed origin with a presigned test object. |
| Smokescreen | The local proxy refused both checklist destinations with explicit ACL decisions. | Run the same checks through the private production proxy and confirm two denied decisions in its logs. |
| ClamAV | The live integration tests submitted the EICAR fixture and confirmed rejection before parsing. | Repeat the EICAR check from the target worker network and confirm rejection before parsing. |
| Guardrail alerts | A mocked PagerDuty endpoint accepted the test outage and citation spike events. | Verify a test service receives a classifier outage and both spike events. Record the alert IDs. |
| Monthly quotas | Live local tests confirmed token rejection with a stale Redis counter, post-commit counter refresh, and audio quota rejection before synthesis. | Verify token admission and an audio reservation with a dedicated low-quota workspace, and compare its Redis totals with its ledger. |
| Nightly grounding | The golden dataset and scoring tests passed locally. The scheduler and score submission are present in the branch. | Record a scheduled run with the release models, passing thresholds, and all four scores visible in Langfuse. |

For the role check, connect with the production runtime credentials and query the system catalog.

```sql
SELECT current_user, rolsuper, rolbypassrls,
       pg_has_role(current_user, 'db_migrator', 'MEMBER') AS migrator_member
FROM pg_catalog.pg_roles
WHERE rolname = current_user;
```

The expected role is `app_user` with all three flags false. Review the R2 public-access controls, CORS, and lifecycle policies before launch. [R2 public access](https://developers.cloudflare.com/r2/buckets/public-buckets/) [R2 CORS](https://developers.cloudflare.com/r2/buckets/cors/) [R2 lifecycle rules](https://developers.cloudflare.com/r2/buckets/object-lifecycles/)

For PagerDuty, inject `GUARDRAIL_PAGERDUTY_ROUTING_KEY` through ECS secrets in web and worker services. The classifier outage alerts on the first failure. Guardrail blocks and stripped citations alert at 10 and 20 events per five minutes respectively. Redis coordinates thresholds across replicas. Send verification events only to a staging PagerDuty service and record the resulting alert IDs. [PagerDuty Events API](https://docs.pagerduty.com/developer/send-alert-event)

## 6. Incident Runbook (Quick Actions)

- During an LLM provider outage, set `AI_MODEL_FAST` and `AI_MODEL_FLAGSHIP` to healthy `provider:model` identifiers and roll the web and worker services. Ensure the runtime has the corresponding provider credentials.
- When a source is confirmed poisoned, remove it through the authenticated source-delete flow from the owning workspace. This deletes the source and its chunks, invalidates the notebook context cache, and dispatches storage cleanup.
- When queues back up, scale the `ingestion` and `studio` worker pools independently. Inspect failed BullMQ jobs from the private worker network.
