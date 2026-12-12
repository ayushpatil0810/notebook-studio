# AGENTS.md — `apps/worker` (Background Job Workers)

## Scope
Long-running asynchronous BullMQ workers for document ingestion, Studio artifact generation, Audio Overviews, and nightly grounding evals.

## Rules
1. **Idempotency:** Every job stage MUST be safely retryable without duplicating `source_chunks` or leaving partial DB rows. Perform chunk replacement (`DELETE + INSERT`) inside a single `withTenant()` transaction.
2. **Security Gates First:** Never parse a file before magic-byte verification and ClamAV scan pass. Never fetch a URL without `@repo/security/ssrf` (Smokescreen proxy / private CIDR block).
3. **Temp Disk Hygiene:** All FFmpeg / audio scratch files MUST be created inside an isolated per-job temp directory and deleted inside a `finally {}` block.
4. **Pre-TTS Gate:** NEVER call TTS synthesis until the Audio Overview script passes the Faithfulness Verifier gate (`docs/07-STUDIO-ARTIFACTS-AND-AUDIO.md`).
5. **Metering:** Record token usage and `audio_seconds` in `usage_ledger` on every completed job.
6. **Git commits.** Use the `worker` Conventional Commit scope (`<type>(worker): <imperative summary>`). Keep each commit atomic and pass the repository's green-tree checks, including affected worker tests, before committing.
