import { expect, test } from "vitest";
import {
  loadGoldenDataset,
  scoreAnswer,
  summarizeGrounding,
} from "./grounding.js";

test("loads curated cases for paged documents, tables, and transcript timestamps", async () => {
  const { documents } = await loadGoldenDataset();
  expect(documents.flatMap(({ questions }) => questions)).toHaveLength(36);
  expect(new Set(documents.map(({ format }) => format))).toEqual(
    new Set(["pdf", "table", "transcript"]),
  );
});

test("penalizes unsupported claims, misattached citations, and failed abstention", () => {
  const question = {
    id: "sample",
    question: "Which site closed?",
    reference: "West",
    citations: ["S1-C1"],
  };
  const mixed = scoreAnswer(question, ["S1-C1", "S1-C1", "S1-C2"], {
    claims: [{ entailed: true }, { entailed: false }],
    citations: [true, false, true],
    answeredReference: true,
    abstained: false,
  });
  const refusal = scoreAnswer(
    { ...question, reference: null, citations: [] },
    [],
    {
      claims: [],
      citations: [],
      answeredReference: false,
      abstained: true,
    },
  );
  const missing = scoreAnswer(question, [], {
    claims: [],
    citations: [],
    answeredReference: false,
    abstained: true,
  });
  const fabricated = scoreAnswer(
    { ...question, reference: null, citations: [] },
    [],
    {
      claims: [{ entailed: false }],
      citations: [],
      answeredReference: false,
      abstained: false,
    },
  );
  expect(
    summarizeGrounding(
      [mixed, refusal, missing, fabricated],
      [
        { correct: 80, total: 100 },
        { correct: 160, total: 200 },
      ],
    ),
  ).toEqual({
    scores: {
      faithfulness: 1 / 4,
      citationPrecision: 1 / 4,
      abstentionAccuracy: 1 / 2,
      cacheHitRatio: 0.8,
    },
    failed: ["faithfulness", "citationPrecision", "abstentionAccuracy"],
  });
  expect(() =>
    scoreAnswer(question, ["S1-C1"], {
      claims: [],
      citations: [],
      answeredReference: false,
      abstained: false,
    }),
  ).toThrow("GROUNDING_JUDGE_CITATION_COUNT_MISMATCH");
});
