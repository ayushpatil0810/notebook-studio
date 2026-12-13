import type { ContextChunk } from "@repo/ai/context-router";
import type {
  AudioScript,
  FaithfulnessAudit,
} from "@repo/shared/artifact-schemas";
import { expect, it, vi } from "vitest";
import { verifyAudioBeforeSynthesis } from "./faithfulness.js";

const chapter: ContextChunk = {
  sourceId: "one",
  chunkId: "chunk",
  chunkCode: "S1-C1",
  chunkIndex: 0,
  content: "The verbatim source reports 12 participants.",
  tokenCount: 10,
  headingPath: null,
  pageNumber: null,
  startChar: null,
  endChar: null,
  bbox: null,
  timestampStart: null,
};
const chunks = new Map([[chapter.chunkCode, chapter]]);
const script: AudioScript = {
  title: "Synthetic briefing",
  turns: Array.from({ length: 7 }, (_, i) => ({
    id: `t${i}`,
    speaker: i % 2 ? "HostB" : "HostA",
    text:
      i === 1
        ? "The report included 25 people."
        : "The report lists 12 people.",
    sourceRefs: ["S1-C1"],
  })),
};
const flagged: FaithfulnessAudit = {
  overallScore: 0.8,
  unsupportedTurns: [
    {
      turnId: "t1",
      reason: "Incorrect count.",
      suggestedFix: "Say 12 participants.",
    },
  ],
};
const passed = { overallScore: 0.95, unsupportedTurns: [] };

it("audits verbatim evidence and rewrites only flagged turns exactly once before passing", async () => {
  const audit = vi
    .fn<Parameters<typeof verifyAudioBeforeSynthesis>[2]["audit"]>()
    .mockResolvedValueOnce(flagged)
    .mockResolvedValueOnce(passed);
  const rewrite = vi
    .fn<Parameters<typeof verifyAudioBeforeSynthesis>[2]["rewrite"]>()
    .mockImplementation(async ([entry]) => ({
      turns: entry
        ? [{ ...entry.turn, text: "The report included 12 people." }]
        : [],
    }));
  const result = await verifyAudioBeforeSynthesis(script, chunks, {
    audit,
    rewrite,
    onPruned: vi.fn(),
  });
  expect(audit).toHaveBeenCalledTimes(2);
  expect(audit.mock.calls[0]?.[0][1]?.passages).toEqual([
    { code: "S1-C1", text: chapter.content },
  ]);
  expect(rewrite).toHaveBeenCalledOnce();
  expect(rewrite.mock.calls[0]?.[0].map(({ turn }) => turn.id)).toEqual(["t1"]);
  expect(result.script.turns[0]).toEqual(script.turns[0]);
  expect(result.script.turns[1]?.text).toBe("The report included 12 people.");
});

it("blocks synthesis if the rewritten turn remains below the acceptance threshold", async () => {
  const audit = vi
    .fn<Parameters<typeof verifyAudioBeforeSynthesis>[2]["audit"]>()
    .mockResolvedValueOnce(flagged)
    .mockResolvedValueOnce({ ...flagged, overallScore: 0.85 });
  const rewrite = vi
    .fn<Parameters<typeof verifyAudioBeforeSynthesis>[2]["rewrite"]>()
    .mockImplementation(async (evidence) => ({
      turns: evidence.map(({ turn }) => turn),
    }));
  const synthesis = vi.fn();
  await expect(
    verifyAudioBeforeSynthesis(script, chunks, {
      audit,
      rewrite,
      onPruned: vi.fn(),
    }).then(synthesis),
  ).rejects.toMatchObject({ code: "GUARDRAIL_BLOCKED" });
  expect(rewrite).toHaveBeenCalledOnce();
  expect(synthesis).not.toHaveBeenCalled();
});

it("can drop the remaining unsupported turn after rewrite and verify the reduced script", async () => {
  const audit = vi
    .fn<Parameters<typeof verifyAudioBeforeSynthesis>[2]["audit"]>()
    .mockResolvedValueOnce(flagged)
    .mockResolvedValueOnce(flagged)
    .mockResolvedValueOnce(passed);
  const rewrite = vi
    .fn<Parameters<typeof verifyAudioBeforeSynthesis>[2]["rewrite"]>()
    .mockImplementation(async (evidence) => ({
      turns: evidence.map(({ turn }) => turn),
    }));
  const onPruned = vi.fn();
  const result = await verifyAudioBeforeSynthesis(script, chunks, {
    audit,
    rewrite,
    onPruned,
  });
  expect(result.script.turns.map(({ id }) => id)).not.toContain("t1");
  expect(onPruned).toHaveBeenCalledWith(1);
  expect(audit).toHaveBeenCalledTimes(3);
  expect(rewrite).toHaveBeenCalledOnce();
});
