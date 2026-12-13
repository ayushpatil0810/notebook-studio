import { randomUUID } from "node:crypto";
import {
  createInputClassifier,
  createInputGuardrail,
} from "@repo/ai/guardrails";
import {
  createModelRegistry,
  createRedisProviderCircuit,
} from "@repo/ai/models";
import { createStudioModels } from "@repo/ai/studio-artifacts";
import { createTenantDatabase } from "@repo/db";
import type { Env } from "@repo/shared/env";
import { AppError } from "@repo/shared/errors";
import {
  STUDIO_QUEUE,
  studioJobSchema,
  type ArtifactRef,
} from "@repo/shared/studio-job";
import { UnrecoverableError, Worker } from "bullmq";
import { Redis } from "ioredis";
import { createIngestionStorage } from "../storage.js";
import { createStudioProcessor, type StudioDependencies } from "./processor.js";
import { createAudioMaster } from "./tts.js";

interface RuntimeOptions {
  prefix?: string;
  models?: StudioDependencies["models"];
  masterAudio?: StudioDependencies["masterAudio"];
}

export function createStudioRuntime(
  env: Env,
  { prefix, models, masterAudio }: RuntimeOptions = {},
) {
  if ((models || masterAudio) && env.NODE_ENV !== "test")
    throw new AppError(
      "VALIDATION_ERROR",
      "Studio fixture adapters require test mode.",
      500,
    );
  const db = createTenantDatabase(env.DATABASE_URL);
  const storage = createIngestionStorage(env);
  const control = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: 1,
    connectTimeout: 5_000,
    commandTimeout: 8_000,
  });
  const connection = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    connectTimeout: 5_000,
  });
  const warning = (event: string, ref?: ArtifactRef, count?: number) =>
    console.warn(
      JSON.stringify({
        event,
        ...ref,
        ...(count === undefined ? {} : { count }),
      }),
    );
  control.on("error", () => warning("studio.redis_error"));
  connection.on("error", () => warning("studio.worker_redis_error"));

  const registry = createModelRegistry(
    env,
    createRedisProviderCircuit(control),
    () => warning("studio.circuit_unavailable"),
  );
  const process = createStudioProcessor({
    db,
    delimiterSecret: env.CACHE_DELIMITER_SECRET,
    tokenThreshold: env.LONG_CONTEXT_TOKEN_THRESHOLD,
    models:
      models ??
      ((meter) => {
        const onEvent = ({
          stage,
          action,
          rule,
        }: {
          stage: string;
          action: string;
          rule: string;
        }) => {
          if (
            action === "block" ||
            action === "redact" ||
            rule === "classifier_unavailable"
          )
            warning(`studio.guardrail.${stage}.${rule}`);
        };
        const checkInput = createInputGuardrail(
          {
            failureMode: env.GUARDRAIL_FAILURE_MODE,
            classifierTimeoutMs: env.GUARDRAIL_TIMEOUT_MS,
            onEvent,
          },
          createInputClassifier(env),
        );
        return createStudioModels(
          registry,
          env.CACHE_DELIMITER_SECRET,
          { checkInput, onEvent },
          meter,
        );
      }),
    masterAudio: masterAudio ?? createAudioMaster(env),
    uploadAudio: storage.storeArtifactAudio,
    async publish({ notebookId, artifactId }, status) {
      await control.publish(
        `notebook:${notebookId}:events`,
        JSON.stringify({ type: "artifact.updated", artifactId, status }),
      );
    },
    onPruned(ref, count) {
      warning("studio.audio_unsupported_turns_removed", ref, count);
      void recordPrunedWarning(env, ref, count).catch(() =>
        warning("studio.langfuse_unavailable", ref),
      );
    },
  });
  const worker = new Worker<unknown, void>(
    STUDIO_QUEUE,
    async (job) => {
      const parsed = studioJobSchema.safeParse({
        name: job.name,
        data: job.data,
      });
      if (!parsed.success) throw new UnrecoverableError("INVALID_STUDIO_JOB");
      try {
        await process(
          parsed.data.data,
          job.attemptsMade + 1 >= (job.opts.attempts || 1),
        );
      } catch (error) {
        if (error instanceof AppError && error.statusCode < 500)
          throw new UnrecoverableError(error.code);
        // BullMQ retains the safe failure code, without the upstream request and response.
        // eslint-disable-next-line preserve-caught-error
        throw new Error(
          error instanceof AppError ? error.code : "STUDIO_GENERATION_FAILED",
        );
      }
    },
    { connection, concurrency: 1, ...(prefix ? { prefix } : {}) },
  );
  worker.on("error", () => warning("studio.worker_error"));
  worker.on("failed", () => warning("studio.job_failed"));
  return {
    worker,
    async close() {
      try {
        await worker.close();
      } finally {
        connection.disconnect();
        control.disconnect();
        storage.close();
        await db.close();
      }
    },
  };
}

async function recordPrunedWarning(env: Env, ref: ArtifactRef, count: number) {
  if (!env.LANGFUSE_PUBLIC_KEY || !env.LANGFUSE_SECRET_KEY) return;
  const traceId = ref.artifactId.replaceAll("-", "");
  const auth = Buffer.from(
    `${env.LANGFUSE_PUBLIC_KEY}:${env.LANGFUSE_SECRET_KEY}`,
  ).toString("base64");
  const timestamp = new Date().toISOString();
  const response = await fetch(
    new URL("/api/public/ingestion", env.LANGFUSE_BASE_URL),
    {
      method: "POST",
      headers: {
        authorization: `Basic ${auth}`,
        "content-type": "application/json",
      },
      redirect: "error",
      signal: AbortSignal.timeout(2_500),
      body: JSON.stringify({
        batch: [
          {
            id: randomUUID(),
            type: "trace-create",
            timestamp,
            body: { id: traceId, name: "audio-overview" },
          },
          {
            id: randomUUID(),
            type: "event-create",
            timestamp,
            body: {
              id: randomUUID().replaceAll("-", ""),
              traceId,
              name: "audio-unsupported-turns-removed",
              level: "WARNING",
              metadata: { count },
            },
          },
        ],
      }),
    },
  );
  await response.body?.cancel();
  if (!response.ok) throw new Error("Studio telemetry was unavailable.");
}
