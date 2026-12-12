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
docker compose -f infra/docker-compose.yml up -d
pnpm dev
```

The web scaffold opens at `http://localhost:3000`. To check worker configuration, run `pnpm build` followed by `pnpm --filter @repo/worker check:env`. Add `--profile security` to the Compose command to start ClamAV. The first MinIO build compiles the pinned upstream server and client and may take several minutes.

## Phase 1 verification

```sh
docker compose -f infra/docker-compose.yml up -d && pnpm typecheck && pnpm lint && pnpm test
```

Follow the [Git workflow](AGENTS.md#6-git-workflow--atomic-commit-protocol) and [CI runbook](docs/12-DEPLOYMENT-AND-RUNBOOK.md#branch-protection-for-main) when contributing.
