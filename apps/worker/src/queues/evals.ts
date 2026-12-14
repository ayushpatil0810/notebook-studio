import { Queue, UnrecoverableError, Worker } from "bullmq";
import { Redis } from "ioredis";
import { z } from "zod";
import type { Env } from "@repo/shared/env";
import { queueTelemetry } from "@repo/shared/telemetry";
import { runGrounding } from "./grounding.js";

const queueName = "grounding-evals";
const jobName = "evaluate-grounding";
const runSchema = z.object({
  name: z.literal(jobName),
  data: z.object({ version: z.literal(1) }).strict(),
});

export function createEvalRuntime(env: Env, flush: () => Promise<void>) {
  const warn = (event: string) => console.warn(JSON.stringify({ event }));
  const producer = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: 1,
    connectTimeout: 5_000,
    commandTimeout: 8_000,
  });
  const consumer = new Redis(env.REDIS_URL, {
    maxRetriesPerRequest: null,
    connectTimeout: 5_000,
  });
  producer.on("error", () => warn("eval.redis_error"));
  consumer.on("error", () => warn("eval.worker_redis_error"));
  const queue = new Queue(queueName, {
    connection: producer,
    telemetry: queueTelemetry,
  });
  queue.on("error", () => warn("eval.queue_error"));
  const worker = new Worker(
    queueName,
    async (job) => {
      if (!runSchema.safeParse({ name: job.name, data: job.data }).success)
        throw new UnrecoverableError("GROUNDING_JOB_INVALID");
      const report = await runGrounding(env, flush).catch(() => {
        throw new Error("GROUNDING_EVAL_EXECUTION_FAILED");
      });
      if (report.failed.length)
        throw new UnrecoverableError("GROUNDING_THRESHOLDS_FAILED");
      return report;
    },
    { connection: consumer, concurrency: 1, telemetry: queueTelemetry },
  );
  worker.on("error", () => warn("eval.worker_error"));
  worker.on("failed", () => warn("eval.job_failed"));
  return {
    isReady: () => worker.isRunning() && consumer.status === "ready",
    async ready() {
      await worker.waitUntilReady();
      await queue.upsertJobScheduler(
        "nightly-grounding",
        { pattern: "0 17 2 * * *", tz: "UTC" },
        {
          name: jobName,
          data: { version: 1 },
          opts: {
            attempts: 2,
            backoff: { type: "fixed", delay: 60_000 },
            removeOnComplete: { count: 14 },
            removeOnFail: { count: 30 },
          },
        },
      );
    },
    async close() {
      try {
        await Promise.all([worker.close(), queue.close()]);
      } finally {
        producer.disconnect();
        consumer.disconnect();
      }
    },
  };
}
