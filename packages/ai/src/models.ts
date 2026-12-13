import { createAnthropic } from "@ai-sdk/anthropic";
import { createGoogleGenerativeAI } from "@ai-sdk/google";
import { createOpenAI } from "@ai-sdk/openai";
import type {
  LanguageModelV4,
  SharedV4ProviderOptions,
} from "@ai-sdk/provider";
import type { Env } from "@repo/shared/env";
import { AppError } from "@repo/shared/errors";
import { APICallError, RetryError, embed } from "ai";
import { z } from "zod";
import type { RoutedContext } from "./context-router.js";
import type { ProviderCircuit } from "./provider-circuit.js";
import { RerankerError, rerankChunks } from "./reranker.js";

export { createRedisProviderCircuit } from "./provider-circuit.js";

export const modelCallOptions = {
  maxRetries: 2,
  timeout: { firstChunkMs: 12_000, chunkMs: 12_000, totalMs: 90_000 },
};

const providerName = z.enum(["openai", "google", "anthropic", "cohere", "bge"]);
type Provider = z.infer<typeof providerName>;
type LanguageProvider = Extract<Provider, "openai" | "google" | "anthropic">;
type LanguageTier = "fast" | "flagship";
export interface ModelIdentity {
  id: string;
  provider: LanguageProvider;
}

function parseModel(value: string) {
  const match = /^(\w+):([\w./-]+)$/u.exec(value);
  const provider = providerName.safeParse(match?.[1]);
  if (!provider.success || !match?.[2]) throw unavailable();
  return { provider: provider.data, id: match[2] };
}

function unavailable() {
  return new AppError(
    "PROVIDER_UNAVAILABLE",
    "The model provider is unavailable.",
    503,
  );
}

export function isProviderFailure(error: unknown): boolean {
  if (RetryError.isInstance(error)) return isProviderFailure(error.lastError);
  if (APICallError.isInstance(error))
    return error.statusCode === undefined
      ? error.isRetryable
      : error.statusCode >= 500;
  if (error instanceof RerankerError) return error.statusCode >= 500;
  return (
    error instanceof Error &&
    ["TimeoutError", "AbortError"].includes(error.name)
  );
}

export function cacheOptions(
  context: RoutedContext,
  provider: LanguageProvider,
): {
  prefixOptions?: SharedV4ProviderOptions;
  providerOptions?: SharedV4ProviderOptions;
} {
  if (provider === "openai")
    return {
      providerOptions: {
        openai: {
          store: false,
          ...(context.mode === "context_cache"
            ? { promptCacheKey: context.cacheFingerprint }
            : {}),
        },
      },
    };
  if (context.mode !== "context_cache") return {};
  if (provider === "anthropic")
    return {
      prefixOptions: { anthropic: { cacheControl: { type: "ephemeral" } } },
    };
  // Gemini uses implicit prefix caching.
  return {};
}

export function createModelRegistry(
  env: Pick<
    Env,
    | "AI_MODEL_FAST"
    | "AI_MODEL_FAST_FALLBACK"
    | "AI_MODEL_FLAGSHIP"
    | "AI_MODEL_FLAGSHIP_FALLBACK"
    | "AI_MODEL_EMBEDDING"
    | "AI_MODEL_RERANK"
    | "OPENAI_API_KEY"
    | "GOOGLE_GENERATIVE_AI_API_KEY"
    | "ANTHROPIC_API_KEY"
    | "COHERE_API_KEY"
    | "BGE_RERANK_URL"
    | "BGE_RERANK_API_KEY"
  >,
  circuit: ProviderCircuit,
  onCircuitError: () => void,
) {
  const openai =
    env.OPENAI_API_KEY && createOpenAI({ apiKey: env.OPENAI_API_KEY });
  const google =
    env.GOOGLE_GENERATIVE_AI_API_KEY &&
    createGoogleGenerativeAI({ apiKey: env.GOOGLE_GENERATIVE_AI_API_KEY });
  const anthropic =
    env.ANTHROPIC_API_KEY && createAnthropic({ apiKey: env.ANTHROPIC_API_KEY });
  const tiers = {
    fast: [env.AI_MODEL_FAST, env.AI_MODEL_FAST_FALLBACK],
    flagship: [env.AI_MODEL_FLAGSHIP, env.AI_MODEL_FLAGSHIP_FALLBACK],
    embedding: env.AI_MODEL_EMBEDDING,
    rerank: env.AI_MODEL_RERANK,
  };

  async function record(provider: Provider, error?: unknown) {
    try {
      if (error === undefined || isProviderFailure(error))
        await circuit.record(provider, error !== undefined);
    } catch {
      onCircuitError();
    }
  }

  async function isOpen(provider: Provider) {
    try {
      return await circuit.isOpen(provider);
    } catch {
      onCircuitError();
      return false;
    }
  }

  async function language<T>(
    tier: LanguageTier,
    run: (model: LanguageModelV4, identity: ModelIdentity) => Promise<T>,
    signal?: AbortSignal,
    recordSuccess = true,
  ) {
    for (const identifier of new Set(tiers[tier])) {
      signal?.throwIfAborted();
      const identity = parseModel(identifier);
      const { provider, id } = identity;
      if (
        provider !== "openai" &&
        provider !== "google" &&
        provider !== "anthropic"
      )
        throw unavailable();
      const model = { openai, google, anthropic }[provider];
      if (!model || (await isOpen(provider))) continue;
      try {
        const result = await run(model.languageModel(id), { id, provider });
        if (recordSuccess) await record(provider);
        return result;
      } catch (error) {
        signal?.throwIfAborted();
        if (error instanceof AppError && error.code === "GUARDRAIL_BLOCKED")
          throw error;
        await record(provider, error);
      }
    }
    throw unavailable();
  }

  async function embedding(value: string, abortSignal?: AbortSignal) {
    const { provider, id } = parseModel(tiers.embedding);
    // Query vectors must come from the model used by ingestion for the existing index.
    const model =
      provider === "openai"
        ? openai && openai.embedding(id)
        : provider === "google"
          ? google && google.embedding(id)
          : undefined;
    if (!model || (await isOpen(provider))) throw unavailable();
    try {
      const timeout = AbortSignal.timeout(12_000);
      const result = await embed({
        model,
        value,
        maxRetries: modelCallOptions.maxRetries,
        abortSignal: abortSignal
          ? AbortSignal.any([abortSignal, timeout])
          : timeout,
        providerOptions: {
          openai: { dimensions: 1536 },
          google: { outputDimensionality: 1536 },
        },
      });
      const vector = z
        .array(z.number().finite())
        .length(1536)
        .refine((values) => values.some(Boolean))
        .parse(result.embedding);
      await record(provider);
      return { vector, provider, id, inputTokens: result.usage.tokens };
    } catch (error) {
      abortSignal?.throwIfAborted();
      await record(provider, error);
      throw unavailable();
    }
  }

  async function rerank(
    query: string,
    documents: readonly string[],
    signal: AbortSignal,
  ) {
    const { provider, id } = parseModel(tiers.rerank);
    if (
      (provider !== "cohere" && provider !== "bge") ||
      (await isOpen(provider))
    )
      throw unavailable();
    try {
      const key =
        provider === "cohere" ? env.COHERE_API_KEY : env.BGE_RERANK_API_KEY;
      const result = await rerankChunks(
        {
          provider,
          id,
          ...(key ? { key } : {}),
          ...(env.BGE_RERANK_URL ? { url: env.BGE_RERANK_URL } : {}),
        },
        query,
        documents,
        signal,
      );
      await record(provider);
      return result;
    } catch (error) {
      const reason: unknown = signal.reason;
      if (
        !signal.aborted ||
        (reason instanceof Error && reason.name === "TimeoutError")
      )
        await record(provider, error);
      throw error;
    }
  }

  return { language, embedding, rerank, record };
}
