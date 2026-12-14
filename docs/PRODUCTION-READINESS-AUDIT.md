# Production Readiness Audit

**Release decision** Hold `v1.0.0` for hosted verification and approval.

Audit date is December 15, 2026. The candidate is the `feat/phase-8-observability-evals-deploy` branch through `3116a81`. This audit uses the refreshed `origin/main` at `712af1d`, local Compose services, and synthetic data. GitHub checks read repository metadata.

| Check | Result | Evidence |
| --- | --- | --- |
| Branch and PR ancestry | Pass | Every local and remote-tracking work branch contains the current `origin/main`. GitHub returned zero pull requests. The candidate was audited on its feature branch. |
| Commit and secret hygiene | Pass | Commitlint passed on all reachable commits, including the root. Gitleaks scanned the reachable history and found no leaks. `.env.example` was the sole matching dotenv path. |
| GitHub release controls | Fail | `main` is unprotected and has no effective rules reported by GitHub. GitHub returned no hosted CI runs or deployment environments. |
| Tenant isolation and identity | Pass locally | Reviewed 18 route files with 23 exported HTTP methods, and three worker processors handling five job names. Workspace queries use `withTenant`. Better Auth uses the separate restricted `withIdentity` transaction. Authenticated notebook routes derive the tenant from the session and membership, and job payloads are validated after server-side dispatch. The forged-tenant-header, revoked-membership, and database isolation tests passed. |
| PostgreSQL roles | Pass locally | `app_user` and `auth_runtime` lack `SUPERUSER`, `BYPASSRLS`, `CREATEROLE`, and membership in `db_migrator`. The production catalog checks are pending. |
| R2 quarantine retention | Unverified | Production bucket access was unavailable. Confirm an enabled expiration rule at one day for `quarantine/`, public access disabled, and CORS limited to the production app origin. R2 applies object deletions asynchronously. [R2 lifecycle rules](https://developers.cloudflare.com/r2/buckets/object-lifecycles/) |
| Smokescreen and ClamAV | Pass locally | Smokescreen returned explicit ACL denials for the metadata endpoint and addresses in all three RFC1918 ranges. Live ClamAV rejected EICAR directly and through ingestion before indexing. Repeat both checks from the production worker network. |
| SafeMarkdown and model output | Pass locally | Renderer tests covered raw images, Markdown images, unsafe links, and verified citation buttons. All six Promptfoo cases passed against the authenticated loopback endpoint with fixture model responses. |
| Dependency advisories | Pass | Upgraded Zod for the high-severity advisory and pinned patched esbuild for the affected Drizzle loader. The follow-up scan reported zero advisories across production and development dependencies. [Zod advisory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5) [esbuild advisory](https://github.com/advisories/GHSA-67mh-4wv8-2f99) |
| Clean build and smoke tests | Pass locally | Frozen install, typecheck, lint, build, unit and integration tests, RLS, Playwright, and Promptfoo passed in order. The suite passed 115 unit and live integration tests, 20 RLS tests, three browser tests, and six Promptfoo cases. Both production images built and passed readiness and non-root smoke checks. |
| Hosted alerts, quotas, and grounding | Unverified | Production PagerDuty delivery, quota counters, and a scheduled live grounding run with scores visible in Langfuse require hosted evidence. |

Playwright exercised the packaged standalone server using installed Chrome. The live test suite used four Vitest workers after the initial parallel run hit local test deadlines. The frozen install reported the existing Promptfoo/Nunjucks Chokidar peer mismatch. See the [launch checklist](12-DEPLOYMENT-AND-RUNBOOK.md#5-production-launch-checklist) for the hosted verification steps.
