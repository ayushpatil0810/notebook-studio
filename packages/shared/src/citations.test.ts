import { describe, expect, test } from "vitest";
import { extractDisplayCitations } from "./citations.js";
import type { CitationRecord } from "./types.js";

const first: CitationRecord = {
  chunkCode: "S2-C4",
  chunkId: "chunk-4",
  sourceId: "source-2",
  sourceTitle: "Handbook",
  pageNumber: 4,
  startChar: 8,
  endChar: 20,
  timestampStart: null,
  bbox: null,
  excerpt: "A source excerpt.",
};
const second = {
  ...first,
  chunkCode: "S3-C1",
  chunkId: "chunk-1",
  sourceId: "source-3",
};

describe("extractDisplayCitations", () => {
  test("numbers known citations by first appearance and reuses their number", () => {
    expect(
      extractDisplayCitations("[S2-C4][S3-C1] and [S2-C4]", {
        "S3-C1": second,
        "S2-C4": first,
      }),
    ).toEqual({
      normalizedMarkdown:
        "[1](#cite-S2-C4)[2](#cite-S3-C1) and [1](#cite-S2-C4)",
      ordered: [
        { displayNumber: 1, chunkCode: "S2-C4", record: first },
        { displayNumber: 2, chunkCode: "S3-C1", record: second },
      ],
    });
  });

  test("strips unknown chunk codes and preserves ordinary Markdown", () => {
    expect(
      extractDisplayCitations("**Answer** [S9-C1][reference]", {}),
    ).toEqual({
      normalizedMarkdown: "**Answer** [reference]",
      ordered: [],
    });
  });
});
