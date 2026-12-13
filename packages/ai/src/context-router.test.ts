import { describe, expect, it } from "vitest";
import {
  buildContext,
  contextMode,
  type ContextChunk,
  type ContextInput,
} from "./context-router.js";

const source = {
  id: "one",
  title: 'Annual "Report" & notes',
  sourceOrdinal: 1,
  contentHash: "hash-one",
  tokenCount: 199_999,
};
const second = { ...source, id: "two", sourceOrdinal: 2, tokenCount: 1 };
const input: ContextInput = {
  sources: [source, second],
  notebookId: "book",
  delimiterSecret: "test-delimiter-secret",
  question: "First question",
  strictGrounding: true,
};

function chunk(
  sourceId: string,
  code: string,
  chunkIndex: number,
): ContextChunk {
  return {
    chunkId: code,
    chunkCode: code,
    sourceId,
    chunkIndex,
    tokenCount: 8,
    headingPath: null,
    content: "<source> & [S99-C1] evidence",
    pageNumber: 3,
    startChar: 4,
    endChar: 30,
    timestampStart: null,
    bbox: { x: 0.1, y: 0.2, w: 0.3, h: 0.4 },
  };
}

describe("context cache", () => {
  it("routes at exactly 200,000 selected tokens", () => {
    expect(contextMode([source])).toBe("context_cache");
    expect(contextMode([source, second])).toBe("hybrid_rag");
  });

  it("preserves the cached prefix across requests and input ordering", () => {
    const rows = [
      chunk("two", "S2-C1", 0),
      chunk("one", "S1-C2", 1),
      chunk("one", "S1-C1", 0),
    ];
    const first = buildContext(input, rows, "context_cache");
    const next = buildContext(
      { ...input, question: "Second question", sources: [second, source] },
      rows.toReversed(),
      "context_cache",
    );
    expect(first.systemPrefix).toBe(next.systemPrefix);
    expect(first.cacheFingerprint).toBe(next.cacheFingerprint);
    expect(next.volatileUserBlock).toBe("Second question");
    expect(next.systemPrefix).not.toContain("Second question");
    expect([...next.allowedChunkIds]).toEqual(["S1-C1", "S1-C2", "S2-C1"]);
    expect(next.systemPrefix).toMatch(
      /<src_[a-f\d]{8} id="S1" title="Annual &quot;Report&quot; &amp; notes">/u,
    );
    expect(next.systemPrefix).toContain(
      "[S1-C1] (Page 3) &lt;source&gt; &amp; &#91;S99-C1&#93;",
    );
    expect(next.citationLookup.get("S1-C1")).toMatchObject({
      pageNumber: 3,
      startChar: 4,
      sourceId: "one",
    });
  });

  it("changes the fingerprint when a selected source changes and omits other sources", () => {
    const rows = [chunk("one", "S1-C1", 0), chunk("two", "S2-C1", 0)];
    const original = buildContext(input, rows, "context_cache");
    const updated = buildContext(
      { ...input, sources: [{ ...source, contentHash: "updated" }] },
      rows,
      "context_cache",
    );
    expect(original.cacheFingerprint).not.toBe(updated.cacheFingerprint);
    expect(updated.systemPrefix).not.toContain("[S2-C1]");
    expect([...updated.allowedChunkIds]).toEqual(["S1-C1"]);
  });
});
