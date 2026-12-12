# 05 — Dual-Mode Context Router, Prompt Caching & Tiered Model Routing

## 1. The Core Engineering Decision (`< 200k` vs `>= 200k` Tokens)

Naive top-5 RAG fails on global notebook queries (*"What are the recurring contradictions across all 12 uploaded papers?"*). Notebook Studio solves this with a dynamic **Context Strategy Router** (`packages/ai/src/context-router.ts`):

```ts
export const LONG_CONTEXT_TOKEN_THRESHOLD = 200_000;

export interface RoutedContext {
  mode: "context_cache" | "hybrid_rag";
  systemPrefix: string;                // Stable cacheable prefix (system instructions + sources)
  volatileUserBlock: string;           // Non-cached per-turn block (timestamp, question)
  allowedChunkIds: Set<string>;        // Exact valid [S#-C#] set for streaming verifier
  citationLookup: Map<string, CitationRecord>;
  cacheFingerprint: string;
  providerCacheOptions?: Record<string, unknown>;
}
```

## 2. Mode A: Long-Context Caching (`activeTokens < 200,000`)

When all checked `activeSourceIds[]` fit comfortably under `200,000` tokens:
1. Fetch all non-quarantined `source_chunks` for `activeSourceIds[]` ordered deterministically by `(source_ordinal ASC, chunk_index ASC)`.
2. Compute `fingerprint = sha256(notebookId + ":" + activeSources.map(s => `${s.id}:${s.contentHash}`).sort().join("|"))`.
3. **Prefix-Stability Engineering (Critical for 90–95% Cache Discounts):**
   - Keep `systemPrompt` and the rendered `<sources>` block **byte-for-byte identical** across turns while the same sources remain checked.
   - **NEVER** put `Date.now()`, `requestId`, or per-turn random nonces inside the cached prefix; instead, derive a deterministic per-notebook XML delimiter tag from `hmac_sha256(CACHE_DELIMITER_SECRET, fingerprint).slice(0, 8)` (e.g., `<src_9a3f21c0 id="S1">`) so it stays unguessable to untrusted documents yet 100% cache-stable across turns!
   - Place the conversation history and current user question **after** the cached source prefix.
4. **Provider-Specific Caching Hooks:**
   - **Gemini (Gemini 4 / 3 / 2.5):** Implicit context caching is active automatically on matching prompt prefixes (90–95% cached read discount). Keep `systemInstruction`, `tools`, and reference text identical. For one-off non-repeating jobs (like single-shot summaries), set `cache_control` opt-out ahead of Gemini 4's January 2027 1.25x cache-write billing model. Log `cachedContentTokenCount` from usage metadata to `usage_ledger.cached_input_tokens`.
   - **Anthropic Claude:** Attach `providerOptions: { anthropic: { cacheControl: { type: 'ephemeral' } } }` to the system/source prefix message.
   - **OpenAI:** Automatic prefix caching applies on identical prefixes `>= 1,024` tokens; pass `promptCacheKey: fingerprint`.

## 3. Mode B: Hybrid Search + Cross-Encoder Rerank (`activeTokens >= 200,000`)

When the selected sources exceed `200,000` tokens:
1. **Query Rewriting (Fast Tier):**
   - Pass the last 4 chat turns + current user question to the economy model using `docs/prompts/query-rewriter-system.md`.
   - Outputs `{ standaloneQuery: string, keywordQueries: string[] }` resolving pronouns (*"How did they measure that?"* -> *"How did Smith et al. (2024) measure plasma cortisol?"*).
2. **Hybrid SQL Retrieval:**
   - Embed `standaloneQuery` -> run the `pgvector` HNSW + `tsvector` GIN Reciprocal Rank Fusion query (`docs/03-DATABASE-SCHEMA-AND-RLS.md`) scoped to `activeSourceIds[]`.
   - Retrieve top `60` unique candidate chunks.
3. **Cross-Encoder Reranking:**
   - Send `(standaloneQuery, candidates[0..59])` to **Cohere Rerank v3.5** (or self-hosted `BAAI/bge-reranker-v2-m3` microservice).
   - Select top `25` chunks (capped at `24,000` context tokens) plus adjacent neighbor chunks (`chunkIndex - 1`, `chunkIndex + 1`) for the top 5 hits if they belong to the same section heading.
   - Deduplicate and sort by `(sourceOrdinal, chunkIndex)` so the LLM reads passages in coherent document order.
4. **Fallback:** If the reranker times out (`> 2,500ms`) or returns 5xx, fall back directly to top `25` RRF-ranked chunks and emit a warning metric.

## 4. Tiered Model Routing & Provider Failover (`packages/ai/src/models.ts`)

Configure models centrally via environment variables so operators can swap models without code edits:

| Logical Tier | Env Var | Default Primary (2026) | Default Fallback | Used For |
|---|---|---|---|---|
| `fast` | `AI_MODEL_FAST` | `google:gemini-2.5-flash` (or `gemini-3-flash`) | `openai:gpt-4o-mini` | Source summaries, suggested questions, query rewriting, faithfulness verification |
| `flagship` | `AI_MODEL_FLAGSHIP` | `google:gemini-2.5-pro` (or `anthropic:claude-sonnet-4-5`) | `openai:gpt-4o` | Grounded chat (`<200k` & `>=200k`), Study Guides, Mind Maps, Audio Overview scripts |
| `embedding` | `AI_MODEL_EMBEDDING` | `openai:text-embedding-3-small` (`1536d`) | `google:gemini-embedding-001` (`1536d`) | Chunk & query embeddings (**Note:** switching embedding models requires re-indexing) |
| `rerank` | `AI_MODEL_RERANK` | `cohere:rerank-v3.5` | RRF-only fallback | Cross-encoder reranking for `>=200k` notebooks |

### Circuit Breaker Policy
- Track rolling 60-second 5xx/timeout error rate per provider in Redis.
- If error rate exceeds `30%` over at least `10` requests, open circuit for `30s` and route automatically to the tier's fallback model.
- Configure Vercel AI SDK v7.1 `timeout` (first-content timeout `12s`) and `maxRetries: 2`.
