import { expect, it, vi } from "vitest";
import type { ContextChunk } from "./context-router.js";
import { routeContext } from "./hybrid-context.js";

const source = {
  id: "one",
  sourceOrdinal: 1,
  title: "One",
  contentHash: "hash",
  tokenCount: 200_000,
};
const history = Array.from({ length: 10 }, (_, i) => ({
  role: i % 2 === 0 ? ("user" as const) : ("assistant" as const),
  content: String(i),
}));
const input = {
  notebookId: "notebook",
  sources: [source],
  question: "How did they measure it?",
  delimiterSecret: "test",
  strictGrounding: true,
  history,
};

function chunk(i: number, extra?: Partial<ContextChunk>): ContextChunk {
  return {
    chunkId: String(i),
    sourceId: source.id,
    chunkCode: `S1-C${i + 1}`,
    content: `Passage ${i}`,
    chunkIndex: i,
    headingPath: "Methods",
    tokenCount: 500,
    pageNumber: null,
    timestampStart: null,
    startChar: null,
    endChar: null,
    bbox: null,
    ...extra,
  };
}

function retrieval(rows: ContextChunk[]) {
  return {
    allChunks: vi.fn(async () => [chunk(0)]),
    rewrite: vi.fn(async () => ({
      standaloneQuery: "Cortisol measurement",
      keywordQueries: ["plasma cortisol", "study"],
    })),
    embed: vi.fn(async () => [1]),
    search: vi.fn(async () => rows),
    rerank: vi.fn(async () => rows.map((_, i) => i).reverse()),
    neighbors: vi.fn(async () => [
      chunk(61),
      chunk(62, { headingPath: "Appendix" }),
    ]),
    onRerankFallback: vi.fn(),
  };
}

it("uses the cache below the threshold without calling any retrieval model", async () => {
  const deps = retrieval([]);
  const result = await routeContext(
    { ...input, sources: [{ ...source, tokenCount: 199_999 }] },
    deps,
  );
  expect(result.mode).toBe("context_cache");
  expect(deps.allChunks).toHaveBeenCalledOnce();
  expect(deps.rewrite).not.toHaveBeenCalled();
  expect(deps.search).not.toHaveBeenCalled();
});

it("rewrites, searches, reranks, and includes only in-section neighbors of top hits", async () => {
  const deps = retrieval(Array.from({ length: 31 }, (_, i) => chunk(i * 2)));
  const result = await routeContext(input, deps);
  expect(result.mode).toBe("hybrid_rag");
  expect(deps.rewrite).toHaveBeenCalledWith(input.question, history.slice(2));
  expect(deps.embed).toHaveBeenCalledWith("Cortisol measurement");
  expect(deps.search).toHaveBeenCalledWith('"plasma cortisol" OR "study"', [1]);
  expect(deps.neighbors.mock.calls).toHaveLength(1);
  expect([...result.allowedChunkIds]).toHaveLength(26);
  expect([...result.allowedChunkIds].slice(-3)).toEqual([
    "S1-C59",
    "S1-C61",
    "S1-C62",
  ]);
  expect(result.allowedChunkIds.has("S1-C63")).toBe(false);
  expect(deps.onRerankFallback).not.toHaveBeenCalled();
});

it("falls back to RRF, enforces the token budget, and discards out-of-scope results", async () => {
  const deps = retrieval([
    chunk(0, { sourceId: "other" }),
    ...Array.from({ length: 50 }, (_, i) => chunk(i + 2, { tokenCount: 3000 })),
  ]);
  deps.rerank.mockRejectedValueOnce(new Error("reranker unavailable"));
  const result = await routeContext(input, deps);
  expect(deps.onRerankFallback).toHaveBeenCalledOnce();
  expect(deps.neighbors).not.toHaveBeenCalled();
  expect([...result.allowedChunkIds]).toEqual([
    "S1-C3",
    "S1-C4",
    "S1-C5",
    "S1-C6",
    "S1-C7",
    "S1-C8",
    "S1-C9",
    "S1-C10",
  ]);
});
