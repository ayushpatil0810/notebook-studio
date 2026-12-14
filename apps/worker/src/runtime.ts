import {
  createSourceModels,
  type EmbedSource,
  type SummarizeSource,
} from "@repo/ai/source-models";
import { createMonthlyUsage, createTenantDatabase } from "@repo/db";
import { clamavScanner } from "@repo/security/clamav";
import {
  createDocumentScanner,
  type DocumentScanner,
} from "@repo/security/sanitizer";
import { createSmokescreenFetch } from "@repo/security/ssrf";
import type { Env } from "@repo/shared/env";
import { AppError } from "@repo/shared/errors";
import { createGuardrailAlerts } from "@repo/shared/guardrail-alerts";
import { queueTelemetry, withNotebookScope } from "@repo/shared/telemetry";
import {
  INGESTION_QUEUE,
  ingestionJobSchema,
  ingestionRetry,
  type SourceObject,
} from "@repo/shared/ingestion";
import { Queue, UnrecoverableError, Worker } from "bullmq";
import { Redis } from "ioredis";
import { createDocumentParser } from "./document-parsers.js";
import { createIngestionHandlers } from "./ingestion.js";
import {
  createAudioParser,
  createWebParser,
  createYouTubeParser,
} from "./media-parsers.js";
import { createIngestionStorage } from "./storage.js";

interface Options {
  prefix?: string;
  models?: { embed: EmbedSource; summarize: SummarizeSource };
  scanner?: DocumentScanner;
}

export function createIngestionRuntime(
  env: Env,
  { prefix, models, scanner }: Options = {},
) {
  if (!env.CLAMAV_ENABLED) {
    throw new AppError(
      "VALIDATION_ERROR",
      "Ingestion requires malware scanning.",
      500,
    );
  }
  if (env.NODE_ENV !== "test" && (models || scanner)) {
    throw new AppError(
      "VALIDATION_ERROR",
      "Ingestion fixture adapters require test mode.",
      500,
    );
  }
  const tenantDb = createTenantDatabase(env.DATABASE_URL);
  const storage = createIngestionStorage(env);
  const egress = createSmokescreenFetch(env.SSRF_EGRESS_PROXY_URL);
  const audio = createAudioParser(env);
  const redis = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: 1,
    connectTimeout: 5_000,
    commandTimeout: 10_000,
  });
  const workerConnection = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    connectTimeout: 5_000,
  });
  const audit = (event: string, ref?: SourceObject) =>
    console.info(
      JSON.stringify({
        event,
        ...(ref && {
          tenantId: ref.tenantId,
          notebookId: ref.notebookId,
          sourceId: ref.sourceId,
        }),
      }),
    );
  redis.on("error", () => audit("ingestion.redis_error"));
  workerConnection.on("error", () => audit("ingestion.worker_redis_error"));
  const alerts = createGuardrailAlerts({
    routingKey: env.GUARDRAIL_PAGERDUTY_ROUTING_KEY,
    redis,
    source: "notebook-ingestion-worker",
    warn: (rule) => audit(`ingestion.alert_delivery_failed.${rule}`),
  });
  const queue = new Queue<unknown, void>(INGESTION_QUEUE, {
    connection: redis,
    telemetry: queueTelemetry,
    ...(prefix && { prefix }),
  });
  queue.on("error", () => audit("ingestion.queue_error"));
  const handlers = createIngestionHandlers({
    withTenant: tenantDb.withTenant,
    counters: createMonthlyUsage(redis, tenantDb.withTenant, () =>
      audit("ingestion.usage_cache_unavailable"),
    ),
    storage,
    audio,
    malware: clamavScanner({ host: env.CLAMAV_HOST, port: env.CLAMAV_PORT }),
    scan: scanner ?? createDocumentScanner(env),
    document: createDocumentParser(env),
    web: createWebParser(egress.fetchSource),
    youtube: createYouTubeParser(egress.fetchSource, audio),
    ...(models ?? createSourceModels(env)),
    async publish({ notebookId, sourceId }, status) {
      await redis.publish(
        `notebook:${notebookId}:events`,
        JSON.stringify({ type: "source.updated", sourceId, status }),
      );
    },
    async enqueueSummary(ref) {
      await queue.add("summarize-source", ref, {
        ...ingestionRetry,
        jobId: `summarize-source-${ref.sourceId}`,
      });
    },
    audit(event, ref) {
      audit(event, ref);
      if (event === "GUARDRAIL_BLOCKED")
        void alerts.event({ rule: "document_policy", action: "block" });
    },
  });
  const worker = new Worker<unknown, void>(
    INGESTION_QUEUE,
    async (job) => {
      const result = ingestionJobSchema.safeParse({
        name: job.name,
        data: job.data,
      });
      if (!result.success)
        throw new UnrecoverableError("INVALID_INGESTION_JOB");
      const task = result.data;
      return withNotebookScope(task.data, async () => {
        if (task.name === "purge-notebook") {
          try {
            await handlers.purge(task.data);
          } catch {
            throw new Error("NOTEBOOK_PURGE_FAILED");
          }
          return;
        }
        if (task.name === "summarize-source") {
          try {
            await handlers.summarize(task.data);
          } catch {
            throw new Error("SOURCE_SUMMARY_FAILED");
          }
          return;
        }
        try {
          await handlers.ingest(task.data);
        } catch (error) {
          const failure =
            error instanceof AppError
              ? error
              : new AppError("INTERNAL_ERROR", "Source ingestion failed.");
          const terminal = failure.statusCode < 500;
          if (terminal || job.attemptsMade + 1 >= (job.opts.attempts || 1)) {
            try {
              await handlers.fail(task.data, failure);
            } catch {
              throw new Error("INGESTION_FAILURE_RECORD_FAILED");
            }
          }
          if (terminal) throw new UnrecoverableError(failure.code);
          // BullMQ persists job errors, so keep upstream diagnostics out of Redis.
          // eslint-disable-next-line preserve-caught-error
          throw new Error(failure.code);
        }
      });
    },
    {
      connection: workerConnection,
      telemetry: queueTelemetry,
      concurrency: 2,
      ...(prefix && { prefix }),
    },
  );
  worker.on("error", () => audit("ingestion.worker_error"));
  worker.on("failed", (job) =>
    audit(
      job?.name === "summarize-source"
        ? "source.summary_failed"
        : "ingestion.job_failed",
    ),
  );
  return {
    queue,
    worker,
    isReady: () => worker.isRunning() && workerConnection.status === "ready",
    async close() {
      try {
        await worker.close();
        await queue.close();
      } finally {
        redis.disconnect();
        workerConnection.disconnect();
        storage.close();
        await Promise.all([egress.close(), tenantDb.close()]);
      }
    },
  };
}
