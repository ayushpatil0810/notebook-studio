import { APICallError } from "ai";
import { expect, it, vi } from "vitest";
import { cacheOptions, createModelRegistry } from "./models.js";
import type { RoutedContext } from "./context-router.js";

const config = {
  AI_MODEL_FAST: "google:gemini-fast",
  AI_MODEL_FAST_FALLBACK: "openai:fast-fallback",
  AI_MODEL_FLAGSHIP: "google:gemini-flagship",
  AI_MODEL_FLAGSHIP_FALLBACK: "anthropic:flagship-fallback",
  AI_MODEL_EMBEDDING: "openai:text-embedding-3-small",
  AI_MODEL_RERANK: "cohere:rerank-v3.5",
  OPENAI_API_KEY: "unit-test",
  GOOGLE_GENERATIVE_AI_API_KEY: "unit-test",
  ANTHROPIC_API_KEY: "unit-test",
};

it("fails over on an upstream error and records health by provider", async () => {
  const circuit = {
    isOpen: vi.fn(async () => false),
    record: vi.fn(async () => {}),
  };
  const registry = createModelRegistry(config, circuit, vi.fn());
  const result = await registry.language(
    "flagship",
    async (model, { provider }) => {
      if (provider === "google")
        throw new APICallError({
          message: "unavailable",
          url: "https://example.test",
          requestBodyValues: {},
          statusCode: 503,
        });
      return model.modelId;
    },
  );
  expect(result).toBe("flagship-fallback");
  expect(circuit.record.mock.calls).toEqual([
    ["google", true],
    ["anthropic", false],
  ]);
});

it("skips open provider circuits", async () => {
  const circuit = {
    isOpen: vi.fn(async (provider: string) => provider === "google"),
    record: vi.fn(async () => {}),
  };
  const registry = createModelRegistry(config, circuit, vi.fn());
  expect(
    await registry.language("fast", async (_, identity) => identity.id),
  ).toBe("fast-fallback");
  expect(circuit.record.mock.calls).toEqual([["openai", false]]);
});

it("assigns provider cache settings to the correct part of the request", () => {
  const cached: RoutedContext = {
    mode: "context_cache",
    systemPrefix: "",
    volatileUserBlock: "",
    allowedChunkIds: new Set(),
    citationLookup: new Map(),
    cacheFingerprint: "fingerprint",
  };
  expect(cacheOptions(cached, "google")).toEqual({});
  expect(cacheOptions(cached, "anthropic")).toEqual({
    prefixOptions: { anthropic: { cacheControl: { type: "ephemeral" } } },
  });
  expect(cacheOptions(cached, "openai")).toEqual({
    providerOptions: {
      openai: { promptCacheKey: "fingerprint", store: false },
    },
  });
  expect(cacheOptions({ ...cached, mode: "hybrid_rag" }, "openai")).toEqual({
    providerOptions: { openai: { store: false } },
  });
});
