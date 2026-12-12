# AGENTS.md — `packages/ai` (Context Router, Prompts & Guardrail Middleware)

## Scope
Model registry, `<200k` vs `>=200k` context routing, prompt caching, structured output generators, and `wrapLanguageModel` guardrail middleware.

## Rules
1. **Prefix Stability (`<200k` Mode):** Keep system instructions and sorted source XML blocks byte-for-byte identical across turns for identical `activeSourceIds`. Put timestamps, chat history, and current question AFTER the cached prefix.
2. **XML Data Isolation:** Wrap every source in HMAC-derived XML tags (`<src_<8hex> id="S1">`) derived from `CACHE_DELIMITER_SECRET + fingerprint`.
3. **Guardrails Always On:** Every chat and artifact model call MUST be wrapped with `createNotebookGuardrailMiddleware()`. Never ship unverified `[S#-C#]` citations to the client.
4. **Prompt Versioning:** Bump `promptVersion` whenever editing templates in `docs/prompts/` and run `pnpm eval:security` (Promptfoo) before merging.
5. **Git commits.** Use the `ai` Conventional Commit scope (`<type>(ai): <imperative summary>`). Keep each commit atomic and pass the repository's green-tree checks, including `pnpm eval:security` for prompt, guardrail, or retrieval changes, before committing.
