import { AppError } from "@repo/shared/errors";
import { inGeneration, type ModelPrices } from "@repo/shared/telemetry";
import { generateText, Output } from "ai";
import {
  buildContext,
  contextMode,
  type ContextChunk,
  type ContextInput,
} from "./context-router.js";
import {
  queryRewriterPrompt,
  rewrittenQuerySchema,
  type ConversationMessage,
} from "./prompts/query-rewriter.js";
import { type createModelRegistry, modelCallOptions } from "./models.js";

export function rewriteChatQuery(
  registry: Pick<ReturnType<typeof createModelRegistry>, "language">,
  question: string,
  history: readonly ConversationMessage[],
  abortSignal: AbortSignal,
  prices: ModelPrices = {},
) {
  return registry.language(
    "fast",
    (model, identity) =>
      inGeneration(
        "llm.rewrite_query",
        {
          provider: identity.provider,
          model: identity.id,
          promptVersion: "query-rewriter-v1.0",
          retrievalMode: "hybrid_rag",
        },
        prices,
        async () => {
          const result = await generateText({
            model,
            instructions: queryRewriterPrompt,
            prompt: JSON.stringify({ history, question }),
            output: Output.object({ schema: rewrittenQuerySchema }),
            maxRetries: modelCallOptions.maxRetries,
            timeout: 12_000,
            maxOutputTokens: 1024,
            abortSignal,
            ...(identity.provider === "openai"
              ? { providerOptions: { openai: { store: false } } }
              : {}),
          });
          return {
            result: { query: result.output, identity, usage: result.usage },
            usage: {
              inputTokens: result.usage.inputTokens ?? 0,
              cachedInputTokens:
                result.usage.inputTokenDetails.cacheReadTokens ?? 0,
              outputTokens: result.usage.outputTokens ?? 0,
            },
          };
        },
      ),
    abortSignal,
  );
}

const contextTokenBudget = 24_000;
const topHits = 25;
const neighborSeeds = 5;
const rerankTimeoutMs = 2_500;

export interface ContextRetrieval {
  allChunks(): Promise<readonly ContextChunk[]>;
  rewrite(
    question: string,
    history: readonly ConversationMessage[],
  ): Promise<unknown>;
  embed(question: string): Promise<readonly number[]>;
  search(
    keywords: string,
    embedding: readonly number[],
  ): Promise<readonly ContextChunk[]>;
  rerank(
    query: string,
    candidates: readonly ContextChunk[],
    signal: AbortSignal,
  ): Promise<readonly number[]>;
  neighbors(seeds: readonly ContextChunk[]): Promise<readonly ContextChunk[]>;
  onRerankFallback(): void;
}

function keywordQuery(phrases: readonly string[]) {
  return phrases
    .map((phrase) => phrase.replaceAll('"', " ").trim())
    .filter(Boolean)
    .map((phrase) => `"${phrase}"`)
    .join(" OR ");
}

async function rank(
  query: string,
  candidates: readonly ContextChunk[],
  retrieval: ContextRetrieval,
  requestSignal?: AbortSignal,
) {
  const deadline = AbortSignal.timeout(rerankTimeoutMs);
  const signal = requestSignal
    ? AbortSignal.any([deadline, requestSignal])
    : deadline;
  let onAbort: (() => void) | undefined;
  try {
    const indices = await Promise.race([
      new Promise<never>((_, reject) => {
        onAbort = () => reject(signal.reason);
        if (signal.aborted) onAbort();
        else signal.addEventListener("abort", onAbort, { once: true });
      }),
      retrieval.rerank(query, candidates, signal),
    ]);
    const unique = new Set(indices);
    if (
      unique.size < Math.min(topHits, candidates.length) ||
      unique.size !== indices.length ||
      indices.some(
        (i) => !Number.isInteger(i) || i < 0 || i >= candidates.length,
      )
    ) {
      throw new AppError(
        "PROVIDER_UNAVAILABLE",
        "Invalid reranker result.",
        503,
      );
    }
    return indices.flatMap((i) => candidates[i] ?? []);
  } catch {
    requestSignal?.throwIfAborted();
    retrieval.onRerankFallback();
    return undefined;
  } finally {
    if (onAbort) signal.removeEventListener("abort", onAbort);
  }
}

export async function routeContext(
  input: ContextInput & { history: readonly ConversationMessage[] },
  retrieval: ContextRetrieval,
  threshold?: number,
  signal?: AbortSignal,
) {
  const mode = contextMode(input.sources, threshold);
  if (mode === "context_cache")
    return buildContext(input, await retrieval.allChunks(), mode);

  const rewritten = rewrittenQuerySchema.safeParse(
    await retrieval.rewrite(input.question, input.history.slice(-8)),
  );
  if (!rewritten.success)
    throw new AppError("PROVIDER_UNAVAILABLE", "Invalid rewritten query.", 503);
  const { standaloneQuery, keywordQueries } = rewritten.data;
  const embedding = await retrieval.embed(standaloneQuery);
  const activeIds = new Set(input.sources.map(({ id }) => id));
  const results = await retrieval.search(
    keywordQuery(keywordQueries),
    embedding,
  );
  const candidates = [
    ...new Map(
      results
        .filter((row) => activeIds.has(row.sourceId))
        .map((row) => [row.chunkId, row]),
    ).values(),
  ].slice(0, 60);
  if (!candidates.length) return buildContext(input, [], mode);
  const reranked = await rank(standaloneQuery, candidates, retrieval, signal);
  const ranked = reranked ?? candidates;
  const selected = new Map<string, ContextChunk>();
  let tokens = 0;

  function include(chunk: ContextChunk) {
    if (
      !selected.has(chunk.chunkId) &&
      tokens + chunk.tokenCount <= contextTokenBudget
    ) {
      selected.set(chunk.chunkId, chunk);
      tokens += chunk.tokenCount;
    }
  }

  for (const chunk of ranked.slice(0, topHits)) include(chunk);
  const seeds = [...selected.values()].slice(0, neighborSeeds);
  if (reranked && seeds.length) {
    const nearby = await retrieval.neighbors(seeds);
    for (const seed of seeds) {
      for (const chunk of nearby) {
        if (
          chunk.sourceId === seed.sourceId &&
          chunk.headingPath === seed.headingPath &&
          Math.abs(chunk.chunkIndex - seed.chunkIndex) === 1
        )
          include(chunk);
      }
    }
  }
  return buildContext(input, [...selected.values()], mode);
}
