import {
  createInputClassifier,
  createInputGuardrail,
} from "@repo/ai/guardrails";
import {
  createModelRegistry,
  createRedisProviderCircuit,
} from "@repo/ai/models";
import { createStudioModels } from "@repo/ai/studio-artifacts";
import { createMonthlyUsage, createTenantDatabase } from "@repo/db";
import type { Env } from "@repo/shared/env";
import { AppError } from "@repo/shared/errors";
import { createGuardrailAlerts } from "@repo/shared/guardrail-alerts";
import {
  guardrailEvent,
  queueTelemetry,
  withNotebookScope,
} from "@repo/shared/telemetry";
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
  const alerts = createGuardrailAlerts({
    routingKey: env.GUARDRAIL_PAGERDUTY_ROUTING_KEY,
    redis: control,
    source: "notebook-studio-worker",
    warn: (rule) => warning(`studio.alert_delivery_failed.${rule}`),
  });

  const registry = createModelRegistry(
    env,
    createRedisProviderCircuit(control),
    () => warning("studio.circuit_unavailable"),
  );
  const process = createStudioProcessor({
    db,
    counters: createMonthlyUsage(control, db.withTenant, () =>
      warning("studio.usage_cache_unavailable"),
    ),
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
          guardrailEvent(rule, action);
          if (rule === "invalid_citation") void alerts.citations(1);
          else void alerts.event({ rule, action });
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
          env.AI_MODEL_PRICES_PER_MILLION,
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
      guardrailEvent("unsupported_audio_turns_removed", "redact");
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
        const task = parsed.data.data;
        await withNotebookScope(task, () =>
          process(task, job.attemptsMade + 1 >= (job.opts.attempts || 1)),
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
    {
      connection,
      telemetry: queueTelemetry,
      concurrency: 1,
      ...(prefix ? { prefix } : {}),
    },
  );
  worker.on("error", () => warning("studio.worker_error"));
  worker.on("failed", () => warning("studio.job_failed"));
  return {
    worker,
    isReady: () => worker.isRunning() && connection.status === "ready",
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
