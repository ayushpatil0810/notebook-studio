import { describe, expect, it } from "vitest";
import {
  artifactPayloadSchemas,
  audioScriptSchema,
  faithfulnessAuditSchema,
} from "./artifact-schemas.js";

const refs = ["S1-C1"];
const turns = Array.from({ length: 6 }, (_, index) => ({
  id: `t${index}`,
  speaker: index % 2 === 0 ? "HostA" : "HostB",
  text: "The report gives a concrete result.",
  sourceRefs: refs,
}));
const node = { label: "Quarterly result", summary: "Grounded summary.", refs };
const mindMap = {
  rootId: "root",
  nodes: [
    { ...node, id: "root" },
    { ...node, id: "cost", parentId: "root" },
  ],
  edges: [{ id: "root-cost", source: "root", target: "cost" }],
};

describe("artifact contracts", () => {
  it("validates each persisted payload contract", () => {
    expect(artifactPayloadSchemas.note.parse({ markdown: "" })).toEqual({
      markdown: "",
    });
    expect(
      artifactPayloadSchemas.study_guide.safeParse({
        title: "Guide",
        shortAnswerQuestions: [{ q: "What changed?", a: "Output grew.", refs }],
        essayPrompts: ["Compare the results."],
        glossary: [{ term: "Output", definition: "Completed items.", refs }],
      }).success,
    ).toBe(true);
    expect(
      artifactPayloadSchemas.timeline.safeParse({
        title: "Timeline",
        events: [
          {
            dateLabel: "Q1",
            headline: "The study began",
            summary: "The first trial started in Q1.",
            refs,
          },
        ],
      }).success,
    ).toBe(true);
    expect(
      artifactPayloadSchemas.faq.safeParse({
        title: "FAQ",
        items: [{ question: "How much?", answer: "10 items.", refs }],
      }).success,
    ).toBe(true);
    expect(artifactPayloadSchemas.mind_map.safeParse(mindMap).success).toBe(
      true,
    );
    expect(
      artifactPayloadSchemas.audio_overview.safeParse({
        title: "Briefing",
        durationSeconds: 6,
        script: turns.map((turn, index) => ({
          ...turn,
          startSec: index,
          endSec: index + 1,
        })),
        faithfulnessScore: 0.97,
      }).success,
    ).toBe(true);
  });

  it("rejects invalid citation codes, fields and graph topology", () => {
    expect(
      artifactPayloadSchemas.faq.safeParse({
        title: "FAQ",
        items: [
          { question: "How much?", answer: "10 items.", refs: ["[S1-C1]"] },
        ],
      }).success,
    ).toBe(false);
    expect(
      artifactPayloadSchemas.note.safeParse({ markdown: "a\u0000b" }).success,
    ).toBe(false);
    expect(
      artifactPayloadSchemas.mind_map.safeParse({
        ...mindMap,
        edges: [{ id: "cycle", source: "cost", target: "cost" }],
      }).success,
    ).toBe(false);
  });

  it("rejects malformed dialogue, timestamps and verifier scores", () => {
    expect(
      audioScriptSchema.safeParse({
        title: "Briefing",
        turns: turns.map((turn) => ({ ...turn, speaker: "HostA" })),
      }).success,
    ).toBe(false);
    expect(
      artifactPayloadSchemas.audio_overview.safeParse({
        title: "Briefing",
        durationSeconds: 2,
        faithfulnessScore: 1,
        script: turns.map((turn) => ({ ...turn, startSec: 0, endSec: 3 })),
      }).success,
    ).toBe(false);
    expect(
      faithfulnessAuditSchema.safeParse({
        overallScore: 1.1,
        unsupportedTurns: [],
      }).success,
    ).toBe(false);
  });
});
