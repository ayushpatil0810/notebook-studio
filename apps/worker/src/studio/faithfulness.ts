import type { ContextChunk } from "@repo/ai/context-router";
import type { RewriteEvidence, TurnEvidence } from "@repo/ai/studio-artifacts";
import {
  audioScriptSchema,
  faithfulnessAuditSchema,
  type AudioScript,
  type AudioTurn,
  type FaithfulnessAudit,
} from "@repo/shared/artifact-schemas";
import { AppError } from "@repo/shared/errors";

type Flag = FaithfulnessAudit["unsupportedTurns"][number];
interface GateDependencies {
  audit(evidence: readonly TurnEvidence[]): Promise<FaithfulnessAudit>;
  rewrite(
    evidence: readonly RewriteEvidence[],
  ): Promise<{ turns: AudioTurn[] }>;
  onPruned(count: number): void;
}

const passScore = 0.9;
const pruneScore = 0.85;
const auditBatchSize = 8;

function blocked() {
  return new AppError(
    "GUARDRAIL_BLOCKED",
    "The audio script could not be grounded in the selected sources.",
    422,
  );
}

function passagesFor(
  turn: AudioTurn,
  chunks: ReadonlyMap<string, ContextChunk>,
): TurnEvidence {
  return {
    turn,
    passages: [...new Set(turn.sourceRefs)].flatMap((code) => {
      const chunk = chunks.get(code);
      return chunk ? [{ code, text: chunk.content }] : [];
    }),
  };
}

async function check(
  script: AudioScript,
  chunks: ReadonlyMap<string, ContextChunk>,
  audit: GateDependencies["audit"],
) {
  const flags = new Map<string, Flag>();
  let denominator = 0;
  let weighted = 0;
  for (let offset = 0; offset < script.turns.length; offset += auditBatchSize) {
    const batch = script.turns
      .slice(offset, offset + auditBatchSize)
      .map((turn) => passagesFor(turn, chunks));
    const allowedIds = new Set(batch.map(({ turn }) => turn.id));
    const result = faithfulnessAuditSchema.safeParse(await audit(batch));
    if (
      !result.success ||
      result.data.unsupportedTurns.some(({ turnId }) => !allowedIds.has(turnId))
    )
      throw blocked();
    for (const flag of result.data.unsupportedTurns)
      flags.set(flag.turnId, flag);
    for (const { turn, passages } of batch) {
      if (new Set(turn.sourceRefs).size !== passages.length)
        flags.set(turn.id, {
          turnId: turn.id,
          reason: "Contains an unknown reference.",
          suggestedFix:
            "Use the supplied evidence or keep only a conversational transition.",
        });
    }
    const factual = batch.filter(
      ({ turn }) => turn.sourceRefs.length || flags.has(turn.id),
    );
    const unsupported = factual.filter(({ turn }) => flags.has(turn.id)).length;
    const weight = Math.max(factual.length, 1);
    denominator += weight;
    weighted +=
      Math.min(result.data.overallScore, (weight - unsupported) / weight) *
      weight;
  }
  return { flags, score: weighted / denominator };
}

export async function verifyAudioBeforeSynthesis(
  script: AudioScript,
  chunks: ReadonlyMap<string, ContextChunk>,
  deps: GateDependencies,
) {
  function valid(candidate: AudioScript) {
    const result = audioScriptSchema.safeParse(candidate);
    if (
      !result.success ||
      !result.data.turns.some(({ sourceRefs }) => sourceRefs.length > 0)
    )
      throw blocked();
    return result.data;
  }
  function passed(candidate: {
    score: number;
    flags: ReadonlyMap<string, Flag>;
  }) {
    return candidate.score >= passScore && candidate.flags.size === 0;
  }

  let current = valid(script);
  let result = await check(current, chunks, deps.audit);
  if (passed(result))
    return { script: current, faithfulnessScore: result.score };

  const flagged = current.turns.flatMap((turn) => {
    const flag = result.flags.get(turn.id);
    return flag
      ? [
          {
            ...passagesFor(turn, chunks),
            reason: flag.reason,
            suggestedFix: flag.suggestedFix,
          },
        ]
      : [];
  });
  if (flagged.length === 0) throw blocked();
  const output = await deps.rewrite(flagged);
  const replacements = new Map(output.turns.map((turn) => [turn.id, turn]));
  if (
    replacements.size !== flagged.length ||
    output.turns.length !== flagged.length
  )
    throw blocked();
  for (const { turn, passages } of flagged) {
    const replacement = replacements.get(turn.id);
    if (
      !replacement ||
      replacement.speaker !== turn.speaker ||
      replacement.sourceRefs.some(
        (code) => !passages.some((passage) => passage.code === code),
      )
    )
      throw blocked();
  }
  current = valid({
    ...current,
    turns: current.turns.map((turn) => replacements.get(turn.id) ?? turn),
  });
  result = await check(current, chunks, deps.audit);
  if (passed(result))
    return { script: current, faithfulnessScore: result.score };

  if (result.score < pruneScore && result.flags.size > 0) {
    current = valid({
      ...current,
      turns: current.turns.filter(({ id }) => !result.flags.has(id)),
    });
    deps.onPruned(result.flags.size);
    result = await check(current, chunks, deps.audit);
    if (passed(result))
      return { script: current, faithfulnessScore: result.score };
  }
  throw blocked();
}
