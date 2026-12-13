import type { ExtractedSegment } from "@repo/shared/types";
import { describe, expect, it } from "vitest";
import { chunkDocument, countTokens } from "./chunker.js";

function document(
  parts: {
    text: string;
    headingPath: string;
    pageNumber: number;
    bbox?: ExtractedSegment["bbox"];
    quarantined?: boolean;
  }[],
) {
  let markdown = "";
  const segments = parts.map((part, index) => {
    if (index > 0) markdown += "\n\n";
    const startChar = markdown.length;
    markdown += part.text;
    return {
      ...part,
      startChar,
      endChar: markdown.length,
      bbox: part.bbox ?? null,
      timestampStart: index,
      timestampEnd: index + 1,
    };
  });
  return { markdown, segments };
}

describe("heading-aware chunks", () => {
  it("splits long passages with overlap and exact normalized offsets", () => {
    const { markdown, segments } = document([
      {
        text: " alpha 😀 needle".repeat(600),
        headingPath: "Main",
        pageNumber: 4,
      },
    ]);
    const chunks = chunkDocument(markdown, segments);
    expect(chunks.length).toBeGreaterThan(2);
    for (const chunk of chunks) {
      expect(chunk.text).toBe(markdown.slice(chunk.startChar, chunk.endChar));
      expect(chunk.tokenCount).toBeLessThanOrEqual(800);
      expect(chunk.embeddingText.startsWith("Main\n\n")).toBe(true);
      expect(chunk.pageNumber).toBe(4);
    }
    const [first, second] = chunks;
    expect(
      countTokens(markdown.slice(second?.startChar, first?.endChar)),
    ).toBeGreaterThanOrEqual(75);
  });

  it("keeps headings, pages, tables, and quarantine boundaries intact", () => {
    const table = "| column |\n| ------ |\n" + "| cell |\n".repeat(180);
    const bbox = { x: 0.1, y: 0.2, w: 0.3, h: 0.4 };
    const { markdown, segments } = document([
      { text: "First heading", headingPath: "Main", pageNumber: 1, bbox },
      { text: table, headingPath: "Main", pageNumber: 1 },
      { text: "Next page", headingPath: "Main", pageNumber: 2 },
      {
        text: "[REDACTED]",
        headingPath: "Main",
        pageNumber: 2,
        quarantined: true,
      },
      { text: "Other section", headingPath: "Main / Other", pageNumber: 2 },
    ]);
    const chunks = chunkDocument(markdown, segments);
    expect(chunks.map(({ text }) => text)).toEqual(
      segments.map(({ text }) => text),
    );
    expect(chunks[0]).toMatchObject({
      bbox,
      timestampStart: 0,
      timestampEnd: 1,
    });
    expect(chunks[3]?.quarantined).toBe(true);
  });
});
