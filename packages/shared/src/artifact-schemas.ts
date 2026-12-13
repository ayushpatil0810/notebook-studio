import { z } from "zod";

export const artifactTitle = z.string().trim().min(1).max(120);
export const artifactLength = z.enum(["short", "standard", "deep"]);
export const generatedArtifactType = z.enum([
  "study_guide",
  "timeline",
  "faq",
  "mind_map",
  "audio_overview",
]);
export const artifactPromptVersions = {
  note: "note-v1.0",
  study_guide: "study-guide-v1.0",
  timeline: "timeline-v1.0",
  faq: "faq-v1.0",
  mind_map: "mind-map-v1.0",
  audio_overview: "audio-script-v1.0",
} as const;

export const artifactOptionsSchema = z
  .object({
    length: artifactLength.optional(),
    focusPrompt: z.string().trim().min(1).max(2_000).optional(),
  })
  .strict();

const chunkCode = z
  .string()
  .max(32)
  .regex(/^S[1-9]\d*-C[1-9]\d*$/u);
const refs = z.array(chunkCode).min(1).max(20);
const shortText = z.string().trim().min(1).max(300);
const prose = z.string().trim().min(1).max(2_000);
const offset = z.number().int().nonnegative().nullable();
const coordinates = z.number().min(0).max(1);
const noteCitationSchema = z
  .object({
    chunkCode,
    sourceId: z.string().uuid(),
    sourceTitle: z.string().max(1_000),
    chunkId: z.string().uuid(),
    pageNumber: offset,
    startChar: offset,
    endChar: offset,
    timestampStart: offset,
    bbox: z
      .object({
        x: coordinates,
        y: coordinates,
        w: coordinates,
        h: coordinates,
      })
      .strict()
      .nullable(),
    excerpt: z.string().max(500),
  })
  .strict();

export const noteMarkdown = z
  .string()
  .max(500_000)
  .refine((value) => !value.includes("\u0000"));
export const noteArtifactSchema = z
  .object({
    markdown: noteMarkdown,
    sourceMessageId: z.string().uuid().optional(),
    citations: z.array(noteCitationSchema).max(500).optional(),
  })
  .strict();

export const studyGuideSchema = z
  .object({
    title: artifactTitle,
    shortAnswerQuestions: z
      .array(z.object({ q: shortText, a: prose, refs }).strict())
      .min(1)
      .max(10),
    essayPrompts: z.array(shortText).max(5),
    glossary: z
      .array(z.object({ term: shortText, definition: prose, refs }).strict())
      .max(15),
  })
  .strict();

export const timelineSchema = z
  .object({
    title: artifactTitle,
    events: z
      .array(
        z
          .object({
            dateLabel: z.string().trim().min(1).max(120),
            headline: z.string().trim().min(1).max(90),
            summary: prose,
            refs,
          })
          .strict(),
      )
      .min(1)
      .max(60),
  })
  .strict();

export const faqSchema = z
  .object({
    title: artifactTitle,
    items: z
      .array(z.object({ question: shortText, answer: prose, refs }).strict())
      .min(1)
      .max(12),
  })
  .strict();

const itemId = z.string().min(1).max(100);
export const mindMapShape = z
  .object({
    rootId: z.literal("root"),
    nodes: z
      .array(
        z
          .object({
            id: itemId,
            label: z.string().trim().min(1).max(120),
            summary: prose,
            parentId: itemId.optional(),
            refs,
          })
          .strict(),
      )
      .min(1)
      .max(30),
    edges: z
      .array(z.object({ id: itemId, source: itemId, target: itemId }).strict())
      .max(29),
  })
  .strict();

export const mindMapSchema = mindMapShape.refine(({ rootId, nodes, edges }) => {
  const byId = new Map(nodes.map((node) => [node.id, node]));
  if (
    byId.size !== nodes.length ||
    !byId.has(rootId) ||
    edges.length !== nodes.length - 1
  )
    return false;
  const parents = new Map<string, string>();
  const edgeIds = new Set<string>();
  for (const { id, source, target } of edges) {
    const node = byId.get(target);
    if (
      !node ||
      !byId.has(source) ||
      target === rootId ||
      parents.has(target) ||
      edgeIds.has(id)
    )
      return false;
    if (node.parentId !== undefined && node.parentId !== source) return false;
    parents.set(target, source);
    edgeIds.add(id);
  }
  if (byId.get(rootId)?.parentId !== undefined) return false;
  return nodes.every(({ id }) => {
    const chain = new Set<string>();
    let current = id;
    while (current !== rootId) {
      const parent = parents.get(current);
      if (chain.has(current) || parent === undefined) return false;
      chain.add(current);
      current = parent;
    }
    return true;
  });
}, "Mind-map edges must form a connected tree rooted at root.");

export const audioTurnShape = z
  .object({
    id: itemId,
    speaker: z.enum(["HostA", "HostB"]),
    text: z.string().trim().min(2).max(900),
    sourceRefs: z.array(chunkCode).max(20).default([]),
  })
  .strict();
export const audioScriptShape = z
  .object({
    title: z.string().trim().min(3).max(120),
    turns: z.array(audioTurnShape).min(6).max(80),
  })
  .strict();

function hasUniqueTurns(turns: readonly { id: string; speaker: string }[]) {
  return (
    new Set(turns.map(({ id }) => id)).size === turns.length &&
    new Set(turns.map(({ speaker }) => speaker)).size === 2
  );
}

export const audioScriptSchema = audioScriptShape.refine(
  ({ turns }) => hasUniqueTurns(turns),
  "Audio scripts require unique turn IDs and both hosts.",
);
export const faithfulnessAuditSchema = z
  .object({
    overallScore: z.number().min(0).max(1),
    unsupportedTurns: z
      .array(
        z
          .object({ turnId: itemId, reason: shortText, suggestedFix: prose })
          .strict(),
      )
      .max(80),
  })
  .strict();

const seconds = z.number().finite().nonnegative();
export const audioOverviewSchema = z
  .object({
    title: artifactTitle,
    durationSeconds: seconds.positive(),
    script: z
      .array(
        audioTurnShape.extend({
          startSec: seconds.optional(),
          endSec: seconds.optional(),
        }),
      )
      .min(6)
      .max(80),
    faithfulnessScore: z.number().min(0).max(1),
  })
  .strict()
  .refine(({ durationSeconds, script }) => {
    if (!hasUniqueTurns(script)) return false;
    let previousEnd = 0;
    return script.every(({ startSec, endSec }) => {
      if (startSec === undefined && endSec === undefined) return true;
      if (
        startSec === undefined ||
        endSec === undefined ||
        startSec < previousEnd ||
        endSec <= startSec ||
        endSec > durationSeconds
      )
        return false;
      previousEnd = endSec;
      return true;
    });
  }, "Transcript timestamps must be ordered within the audio duration.");

export const artifactPayloadSchemas = {
  note: noteArtifactSchema,
  study_guide: studyGuideSchema,
  timeline: timelineSchema,
  faq: faqSchema,
  mind_map: mindMapSchema,
  audio_overview: audioOverviewSchema,
} as const;

export type GeneratedArtifactType = z.infer<typeof generatedArtifactType>;
export type ArtifactOptions = z.infer<typeof artifactOptionsSchema>;
export type AudioScript = z.infer<typeof audioScriptSchema>;
export type AudioTurn = AudioScript["turns"][number];
export type FaithfulnessAudit = z.infer<typeof faithfulnessAuditSchema>;
