# Notebook Studio

Notebook Studio is a TypeScript workspace for grounded chat, citations, and study artifacts. See the [architecture](docs/01-ARCHITECTURE.md) and [implementation roadmap](docs/13-IMPLEMENTATION-ROADMAP.md).

## Local development

Use the Node version in [`.node-version`](.node-version), the pnpm version in [`package.json`](package.json), and Docker Compose. Install [Gitleaks](https://github.com/gitleaks/gitleaks/releases) at the version in [`.gitleaks-version`](.gitleaks-version) and make it available on `PATH` for Git hooks.

```sh
corepack enable
pnpm install --frozen-lockfile
cp .env.example .env
```

Replace the two secret placeholders in `.env` with independently generated secrets of at least 32 bytes. The sample database and object-storage credentials are for the loopback-only Compose services. The full [environment reference](docs/schemas/env.example) lists optional provider settings.

```sh
docker compose -f infra/docker-compose.yml --profile security up -d --wait postgres redis minio clamav smokescreen
docker compose -f infra/docker-compose.yml run --rm --no-deps minio-init
pnpm --filter @repo/db db:migrate
pnpm dev
```

Open `http://localhost:3000`. In a second terminal, build and start the ingestion and Studio worker as described below. ClamAV and Smokescreen must be running for the worker to process uploads and URLs. The first MinIO build compiles the pinned upstream server and client and may take several minutes.

## Release verification

Start the full local stack, initialize the bucket, and apply the database migrations. Make FFmpeg and ffprobe available and install Chromium with `pnpm exec playwright install chromium`.

```sh
pnpm install --frozen-lockfile && pnpm typecheck && pnpm lint && pnpm build && \
  pnpm test && pnpm test:rls && pnpm test:e2e && pnpm eval:security
```

Set `WEB_INTEGRATION=1`, `WORKER_INTEGRATION=1`, `STUDIO_INTEGRATION=1`, and `FFMPEG_INTEGRATION=1` for `pnpm test` to include the live integration suites. Follow the [Git workflow](AGENTS.md#6-git-workflow--atomic-commit-protocol) and the [production runbook](docs/12-DEPLOYMENT-AND-RUNBOOK.md) when preparing a release.

After `pnpm build`, run `pnpm --filter @repo/web start` to serve the standalone build locally. Set `HOSTNAME` and `PORT` in the environment to change its listener. Production deployments use the Dockerfiles under [`infra/`](infra/).

## Database migrations and isolation tests

Start Compose and set both PostgreSQL URLs from [`.env.example`](.env.example) in `.env`. Use `DATABASE_MIGRATOR_URL` for migrations and `DATABASE_URL` for application transactions.

```sh
pnpm --filter @repo/db db:migrate
pnpm test:rls
```

For a Compose volume initialized during Phase 1, grant the migrator permission to create its migration schema and install pgcrypto once. Fresh volumes receive this grant during PostgreSQL initialization.

```sh
docker compose -f infra/docker-compose.yml exec -T postgres \
  psql -X -v ON_ERROR_STOP=1 -U postgres -d notebook_studio \
  -c 'GRANT CREATE ON DATABASE notebook_studio TO db_migrator;'
```

The isolation suite creates and cleans up synthetic tenants. For a dedicated non-loopback test instance, set `RLS_TEST_DATABASE_URL` and `RLS_TEST_DATABASE_MIGRATOR_URL` to its app and migrator connections.

## Authentication and live API tests

Set `AUTH_DATABASE_URL` from [`.env.example`](.env.example) before starting the web app. Better Auth uses the restricted identity role for sessions and membership, and the notebook API uses the app role for workspace data.

Volumes initialized before Phase 3 need the identity role once. Start the updated Compose service, run the bootstrap script below, and apply migrations. Fresh volumes already run the script at initialization.

```sh
docker compose -f infra/docker-compose.yml up -d --wait postgres
docker compose -f infra/docker-compose.yml exec -T postgres \
  psql -X -v ON_ERROR_STOP=1 -U postgres -d notebook_studio \
  -f /docker-entrypoint-initdb.d/02-auth-role.sql
pnpm --filter @repo/db db:migrate
```

The live API suite uses PostgreSQL, Redis, and MinIO on loopback and generates its own test secrets. With those services running and migrations applied, run `WEB_INTEGRATION=1 pnpm test`. In PowerShell, set `$env:WEB_INTEGRATION = '1'` before running `pnpm test`.

## Chat security checks

With local PostgreSQL and Redis running and the database migrated, run `pnpm eval:security`. Promptfoo calls the authenticated chat endpoint over loopback with seeded sources and deterministic model responses. To evaluate a configured generation provider, set `CHAT_EVAL_LIVE_MODELS=1` and supply its API key in the environment before running the same command. See the [environment reference](docs/schemas/env.example) for model and classifier settings.

## Ingestion worker and live tests

Start the worker dependencies, initialize the bucket, and apply the migrations.

```sh
docker compose -f infra/docker-compose.yml --profile security up -d --wait postgres redis minio clamav smokescreen
docker compose -f infra/docker-compose.yml run --rm --no-deps minio-init
pnpm --filter @repo/db db:migrate
pnpm --filter @repo/worker... build
pnpm --filter @repo/worker start
```

Set the embedding provider key and model in `.env` before submitting sources. The worker uses the configured fast model for summaries and `DEEPGRAM_API_KEY` for audio transcription. Production uses Docling or LlamaParse for document conversion and Azure Prompt Shields or Lakera for document screening. See [environment settings](docs/schemas/env.example).

Run the live PDF, Markdown, and EICAR tests with `WORKER_INTEGRATION=1 pnpm test`. In PowerShell, set `$env:WORKER_INTEGRATION = '1'` before running `pnpm test`. These tests use local PostgreSQL, Redis, MinIO, and ClamAV with fixture model responses and an isolated queue.

## Studio and Audio Overviews

The worker process consumes both the ingestion and Studio queues. Audio mastering requires FFmpeg with the `loudnorm` filter and `libmp3lame`, plus ffprobe. Set `FFMPEG_PATH` and `FFPROBE_PATH` if the binaries are outside your PATH. Configure a TTS provider, its API key, and distinct voices for the two hosts using the [environment reference](docs/schemas/env.example). Audio jobs reserve workspace quota before synthesis and meter the measured MP3 duration when the finished artifact is saved.

Start local PostgreSQL, Redis, and MinIO and apply the migrations before running `STUDIO_INTEGRATION=1 FFMPEG_INTEGRATION=1 pnpm test`. In PowerShell, set `$env:STUDIO_INTEGRATION = '1'` and `$env:FFMPEG_INTEGRATION = '1'` before running the command. The suite uses synthetic voices and exercises the real queue, quota, storage, and audio mastering.

## Browser workspace tests

Start PostgreSQL, Redis, MinIO, and ClamAV with the local Compose stack, initialize the MinIO bucket, and apply the database migrations. With FFmpeg and ffprobe available, run `pnpm exec playwright install chromium` and `pnpm test:e2e`. The browser suite serves the production build on loopback and uses deterministic model and speech fixtures with the real upload, indexing, and Studio queues. It uses Redis database 14 for its local queues. Set `PLAYWRIGHT_CHANNEL=chrome` or `PLAYWRIGHT_CHANNEL=msedge` to use an installed browser.
