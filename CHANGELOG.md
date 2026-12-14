# Changelog

## 1.0.0

The first Notebook Studio release is pending approval.

### Added

- **shared** add env validation and shared domain contracts (`3f06fed`)
- **web** validate configuration at server startup (`b294ae4`)
- **worker** validate configuration at process startup (`0b47807`)
- **infra** add local development services (`3b1b7a7`)
- **db** define drizzle tables and search indexes (`fa15fb0`)
- **db** install the schema with forced tenant isolation (`b2f6d88`)
- **db** scope database transactions to a tenant (`5ebc491`)
- **db** add the tenant-scoped notebook repository (`7190557`)
- **db** add the tenant-scoped source repository (`1bb171c`)
- **db** add transactional source chunk replacement (`5d3bd53`)
- **db** add the tenant-scoped message repository (`46af9e6`)
- **db** add the tenant-scoped artifact repository (`6c74ab6`)
- **db** add an append-only usage repository (`6b4bdeb`)
- **db** add tenant-scoped hybrid chunk search (`12e16f1`)
- **db** isolate identity records and provision workspaces (`8e9c4d0`)
- **web** resolve tenant membership in auth sessions (`7f218a0`)
- **web** guard api requests with redis limits and logging (`7eb9f88`)
- **shared** define ingestion and purge job contracts (`42094ba`)
- **db** persist scoped notebook dispatches and quotas (`06597a9`)
- **web** adapt durable handoffs to s3 and bullmq (`9bef611`)
- **web** add authenticated notebook crud routes (`374385d`)
- **web** presign source uploads to quarantine (`01acbd3`)
- **web** queue committed uploads once (`a4a4b64`)
- **web** serve verified files and clean deleted sources (`4732943`)
- **web** stream authorized notebook events over sse (`9f7c9b5`)
- **security** verify upload formats and sizes (`031512d`)
- **security** enforce source url egress policy (`a287181`)
- **security** stream quarantine uploads to clamd (`4cd60a0`)
- **security** scrub and screen untrusted source text (`6a055fb`)
- **ai** chunk source text with layout and heading context (`5518714`)
- **worker** parse uploaded documents with layout metadata (`cdacc22`)
- **ai** batch source embeddings and generate summaries (`1f81469`)
- **worker** extract web captions and audio source text (`7f34b41`)
- **worker** index screened sources from the ingestion queue (`cac50e8`)
- **worker** enqueue url and inline markdown sources (`be68bab`)
- **ai** build the cached long-context prompt (`adf367c`)
- **ai** add tiered models and provider failover (`86f7689`)
- **ai** route large contexts through hybrid retrieval (`754a207`)
- **ai** verify citations in streamed model output (`da05dd3`)
- **web** stream guarded notebook chat responses (`9c38cf4`)
- **shared** define studio artifact schemas (`b1bc749`)
- **web** promote a note to a notebook source (`dcd88e9`)
- **web** queue studio artifacts and serve signed audio (`08830b2`)
- **ai** generate grounded studio artifacts (`380a6b0`)
- **worker** enforce pre-tts audio script verification (`261249b`)
- **worker** synthesize and normalize two-host audio (`ed9cbd1`)
- **worker** run the studio artifact queue (`d1d4e5e`)
- **web** add the responsive three-pane workspace (`59919c8`)
- **web** render grounded chat with safe markdown (`3ceccb6`)
- **web** upload sources and highlight cited passages (`6d9ece2`)
- **web** add studio viewers and synced audio playback (`4df7bd2`)
- **web** trace notebook requests and worker generations (`d28d5fa`)
- **evals** run nightly golden grounding evaluation (`2cf5f8d`)
- **infra** route guardrail incidents to pagerduty (`bb1037f`)
- **worker** reconcile monthly quota counters with ledger (`b78c2b0`)

### Fixed

- **repo** close gaps in workspace import checks (`e414249`)
- **web** resolve api imports in the production build (`f0fac6b`)
- **security** align clamd limits with supported uploads (`13e2d1e`)
- **worker** preserve page geometry from hosted parsers (`e6db1a4`)
- **security** batch document screening and normalize hidden text (`e543de4`)
- **security** apply ingestion deadline during dns lookup (`19c6104`)
- **worker** preserve tables in html source conversion (`e55d45b`)
- **security** require exact pdf signature bytes (`509b52b`)
- **ai** keep hybrid fallback on rrf-ranked passages (`ee41275`)
- **ai** honor written artifact length options (`a60973e`)
- **web** label mobile workspace navigation (`9228140`)
- **deps** upgrade runtime validation to patched zod (`b3f7ca2`)
- **deps** patch the drizzle loader esbuild dependency (`e61a140`)
- **web** run the standalone server for production checks (`54e59ef`)
- **docs** correct setup and incident runbook commands (`3116a81`)

### Continuous integration

- **repo** require git and workspace checks on pull requests (`830b981`)
- **db** run tenant isolation checks on pull requests (`608f67f`)
- **web** run live api tests with postgres redis and minio (`9544dd5`)
- **worker** run live ingestion checks on pull requests (`c628604`)
- **infra** gate production rollout on ci and grounding (`a8efe1b`)

### Build and packaging

- **infra** package production web and worker images (`b39bb3d`)

### Tests

- **repo** discover suites in every workspace package (`960df32`)
- **web** verify workspace flows in playwright (`edc6031`)

### Documentation

- **repo** import the notebook studio documentation baseline (`712af1d`)
- **repo** define the atomic commit workflow for agents (`7bff867`)
- **docs** specify git checks and main branch protection (`dd06580`)
- **docs** add atomic commit checkpoints to all roadmap phases (`4ba1745`)
- **repo** document local workspace setup and verification (`86d7414`)
- **db** document local migration and rls verification (`38a6a50`)
- **web** document api test and auth database setup (`31d5947`)

### Maintenance

- **repo** scaffold the pnpm and turborepo workspace (`7bdaa9c`)
- **repo** enforce staged checks and commit messages (`9f1952e`)
