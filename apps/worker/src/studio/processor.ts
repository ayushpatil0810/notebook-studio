import { randomUUID } from "node:crypto";
import {
  audioTargets,
  type createStudioModels,
  type StudioMeter,
} from "@repo/ai/studio-artifacts";
import {
  artifacts,
  artifactsRepo,
  requireTokenQuota,
  usageRepo,
  type createTenantDatabase,
  type DbTransaction,
  type MonthlyUsage,
} from "@repo/db";
import {
  artifactPayloadSchemas,
  audioOverviewSchema,
  audioScriptSchema,
  type AudioTurn,
} from "@repo/shared/artifact-schemas";
import { AppError } from "@repo/shared/errors";
import {
  artifactAudioKey,
  type ArtifactRef,
  type StudioJob,
} from "@repo/shared/studio-job";
import type { ArtifactStatus } from "@repo/shared/types";
import { and, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { loadStudioEvidence, readStudioSources } from "./evidence.js";
import { verifyAudioBeforeSynthesis } from "./faithfulness.js";

type TenantDb = Pick<ReturnType<typeof createTenantDatabase>, "withTenant">;
type Models = ReturnType<typeof createStudioModels>;
const storedApproval = z
  .object({
    script: audioScriptSchema,
    faithfulnessScore: z.number().min(0.9).max(1),
    meters: z
      .array(
        z
          .object({
            provider: z.string().min(1),
            model: z.string().min(1),
            inputTokens: z.number().int().nonnegative(),
            cachedInputTokens: z.number().int().nonnegative(),
            outputTokens: z.number().int().nonnegative(),
          })
          .strict(),
      )
      .max(30),
  })
  .strict();
type Approval = z.infer<typeof storedApproval>;

interface AudioMaster {
  bytes: Buffer;
  durationSeconds: number;
  timings: { startSec: number; endSec: number }[];
  provider: string;
  model: string;
}

export interface StudioDependencies {
  db: TenantDb;
  counters?: MonthlyUsage;
  delimiterSecret: string;
  tokenThreshold: number;
  models(meter: (usage: StudioMeter) => void): Models;
  masterAudio(turns: readonly AudioTurn[]): Promise<AudioMaster>;
  uploadAudio(ref: ArtifactRef, bytes: Buffer): Promise<void>;
  publish(ref: ArtifactRef, status: ArtifactStatus): Promise<void>;
  onPruned(ref: ArtifactRef, count: number): void;
}

async function locked(tx: DbTransaction, ref: ArtifactRef) {
  const [artifact] = await tx
    .select()
    .from(artifacts)
    .where(
      and(
        eq(artifacts.tenantId, tx.tenantId),
        eq(artifacts.notebookId, ref.notebookId),
        eq(artifacts.id, ref.artifactId),
      ),
    )
    .for("update");
  return artifact;
}

function monthStart() {
  const now = new Date();
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}

async function reserveAudio(
  tx: DbTransaction,
  artifactId: string,
  seconds: number,
  counters?: MonthlyUsage,
) {
  const [limits] = await tx.execute<{ available: number | null }>(
    sql`SELECT public.current_workspace_audio_quota() AS available`,
  );
  const [reservations] = await tx
    .select({
      seconds: sql<string>`coalesce(sum(${artifacts.audioDurationSeconds}), 0)::text`,
    })
    .from(artifacts)
    .where(
      and(
        eq(artifacts.tenantId, tx.tenantId),
        eq(artifacts.type, "audio_overview"),
        eq(artifacts.status, "synthesizing"),
        ne(artifacts.id, artifactId),
      ),
    );
  const since = monthStart();
  const cached =
    (await counters?.cached(tx.tenantId, since, "audio_seconds")) ?? 0n;
  const used = await usageRepo.totalsSince(tx, since);
  const consumed = used.audioSeconds > cached ? used.audioSeconds : cached;
  if (
    limits?.available == null ||
    consumed + BigInt(reservations?.seconds ?? 0) + BigInt(seconds) >
      BigInt(limits.available)
  )
    throw new AppError(
      "QUOTA_EXCEEDED",
      "The workspace audio quota would be exceeded.",
      429,
    );
}

function ledgerMeters() {
  const meters = new Map<string, StudioMeter>();
  function record(usage: StudioMeter) {
    const key = `${usage.provider}:${usage.model}`;
    const previous = meters.get(key);
    meters.set(key, {
      ...usage,
      inputTokens: usage.inputTokens + (previous?.inputTokens ?? 0),
      cachedInputTokens:
        usage.cachedInputTokens + (previous?.cachedInputTokens ?? 0),
      outputTokens: usage.outputTokens + (previous?.outputTokens ?? 0),
    });
  }
  return { record, all: () => [...meters.values()] };
}

export function createStudioProcessor(deps: StudioDependencies) {
  return async (task: StudioJob, finalAttempt: boolean) => {
    const ref: ArtifactRef = {
      tenantId: task.tenantId,
      notebookId: task.notebookId,
      artifactId: task.artifactId,
    };
    const runId = randomUUID();
    const claim = await deps.db.withTenant(ref.tenantId, async (tx) => {
      const artifact = await locked(tx, ref);
      if (!artifact || artifact.type === "note" || artifact.status === "failed")
        return undefined;
      if (artifact.status === "ready") return { artifact, approval: undefined };
      const cached =
        artifact.status === "synthesizing"
          ? storedApproval.safeParse(artifact.payload?.approval)
          : undefined;
      const approval = cached?.success ? cached.data : undefined;
      await artifactsRepo.update(tx, ref.notebookId, ref.artifactId, {
        status: approval ? "synthesizing" : "generating",
        payload: { runId, ...(approval ? { approval } : {}) },
        errorMessage: null,
        ...(approval ? {} : { audioDurationSeconds: null }),
      });
      return { artifact, approval };
    });
    if (!claim) return;
    if (claim.artifact.status === "ready") {
      await deps.publish(ref, "ready");
      return;
    }
    const artifact = claim.artifact;
    if (artifact.type === "note") return;
    const type = artifact.type;
    const scope = { ...ref, sourceIds: artifact.sourceSnapshotIds };
    const usage = ledgerMeters();
    const models = deps.models(usage.record);
    let approval = claim.approval;

    async function transition(
      status: "verifying" | "synthesizing",
      data?: Approval,
      seconds?: number,
    ) {
      const changed = await deps.db.withTenant(ref.tenantId, async (tx) => {
        if (seconds !== undefined)
          await tx.execute(
            sql`SELECT pg_advisory_xact_lock(hashtextextended(${`studio-audio:${tx.tenantId}`}, 0))`,
          );
        const current = await locked(tx, ref);
        if (current?.payload?.runId !== runId) return false;
        if (seconds !== undefined)
          await reserveAudio(tx, ref.artifactId, seconds, deps.counters);
        await artifactsRepo.update(tx, ref.notebookId, ref.artifactId, {
          status,
          payload: { runId, ...(data ? { approval: data } : {}) },
          ...(seconds === undefined ? {} : { audioDurationSeconds: seconds }),
        });
        return true;
      });
      if (changed) await deps.publish(ref, status);
      return changed;
    }

    async function finish(
      payload: Record<string, unknown>,
      title: string,
      meters: readonly StudioMeter[],
      audio?: AudioMaster,
    ) {
      const ready = await deps.db.withTenant(ref.tenantId, async (tx) => {
        await readStudioSources(tx, scope);
        const current = await locked(tx, ref);
        if (current?.payload?.runId !== runId) return false;
        if (audio) await deps.uploadAudio(ref, audio.bytes);
        const audioSeconds = audio ? Math.ceil(audio.durationSeconds) : 0;
        await artifactsRepo.update(tx, ref.notebookId, ref.artifactId, {
          title,
          status: "ready",
          payload,
          errorMessage: null,
          ...(audio
            ? {
                audioDurationSeconds: audioSeconds,
                audioKey: artifactAudioKey(ref),
              }
            : {}),
        });
        for (const meter of meters)
          await usageRepo.record(tx, {
            ...meter,
            notebookId: ref.notebookId,
            userId: artifact.userId,
            operation: "artifact",
            traceId: ref.artifactId,
          });
        if (audio)
          await usageRepo.record(tx, {
            notebookId: ref.notebookId,
            userId: artifact.userId,
            operation: "audio_tts",
            model: audio.model,
            provider: audio.provider,
            audioSeconds,
            traceId: ref.artifactId,
          });
        return true;
      });
      if (ready) {
        await deps.counters?.refresh(ref.tenantId);
        await deps.publish(ref, "ready");
      }
    }

    try {
      if (!approval) {
        await deps.db.withTenant(ref.tenantId, (tx) =>
          requireTokenQuota(tx, deps.counters),
        );
        await deps.publish(ref, "generating");
        const evidence = await loadStudioEvidence(
          deps.db,
          {
            ...scope,
            type,
            options: task.options,
            delimiterSecret: deps.delimiterSecret,
            tokenThreshold: deps.tokenThreshold,
          },
          models,
        );
        if (type !== "audio_overview") {
          const output = await models.artifact(
            type,
            evidence.context,
            task.options,
          );
          const title =
            task.title ??
            ("title" in output && typeof output.title === "string"
              ? output.title
              : artifact.title);
          const payload = artifactPayloadSchemas[type].parse(
            type === "mind_map" ? output : { ...output, title },
          );
          await finish(payload, title, usage.all());
          return;
        }
        const dialogue = await models.script(evidence.context, task.options);
        if (!(await transition("verifying"))) return;
        const verified = await verifyAudioBeforeSynthesis(
          dialogue,
          evidence.exact,
          {
            audit: models.audit,
            rewrite: models.rewrite,
            onPruned: (count) => deps.onPruned(ref, count),
          },
        );
        approval = { ...verified, meters: usage.all() };
      }
      const seconds =
        audioTargets[task.options.length ?? "standard"].maxSeconds;
      if (!(await transition("synthesizing", approval, seconds))) return;
      const audio = await deps.masterAudio(approval.script.turns);
      if (audio.durationSeconds > seconds)
        throw new AppError(
          "QUOTA_EXCEEDED",
          "The mastered audio exceeded the reserved duration.",
          429,
        );
      const title = task.title ?? approval.script.title;
      const payload = audioOverviewSchema.parse({
        title,
        durationSeconds: audio.durationSeconds,
        faithfulnessScore: approval.faithfulnessScore,
        script: approval.script.turns.map((turn, index) => {
          const timing = audio.timings[index];
          if (!timing)
            throw new AppError(
              "PROVIDER_UNAVAILABLE",
              "Audio timings were incomplete.",
              503,
            );
          return { ...turn, ...timing };
        }),
      });
      await finish(payload, title, approval.meters, audio);
    } catch (error) {
      const failure =
        error instanceof AppError
          ? error
          : new AppError("INTERNAL_ERROR", "Studio generation failed.", 500);
      if (failure.statusCode < 500 || finalAttempt) {
        const changed = await deps.db.withTenant(ref.tenantId, async (tx) => {
          const current = await locked(tx, ref);
          if (current?.payload?.runId !== runId) return false;
          await artifactsRepo.update(tx, ref.notebookId, ref.artifactId, {
            status: "failed",
            errorMessage: failure.message,
            payload: null,
            audioDurationSeconds: null,
          });
          return true;
        });
        if (changed) await deps.publish(ref, "failed");
      }
      throw failure;
    }
  };
}
