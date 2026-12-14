import { dispatchRepo, withTenant } from "@repo/db";
import { AppError } from "@repo/shared/errors";
import { queueTelemetry } from "@repo/shared/telemetry";
import {
  dispatchSchema,
  INGESTION_QUEUE,
  ingestionRetry,
  type NotebookDispatch,
} from "@repo/shared/ingestion";
import { Queue } from "bullmq";
import {
  STUDIO_QUEUE,
  studioRetry,
  type StudioJob,
} from "@repo/shared/studio-job";
import { appLogger } from "./logger";
import { redisClient } from "./redis";
import { objectStorage } from "./storage";

type QueuedJob = Extract<
  NotebookDispatch,
  { name: "ingest-source" | "purge-notebook" }
>;
let queue: Queue<QueuedJob["data"], unknown, QueuedJob["name"]> | undefined;
let studio: Queue<StudioJob, unknown, "generate-artifact"> | undefined;

export function ingestionQueue() {
  if (!queue) {
    queue = new Queue<QueuedJob["data"], unknown, QueuedJob["name"]>(
      INGESTION_QUEUE,
      { connection: redisClient(), telemetry: queueTelemetry },
    );
    queue.on("error", () =>
      appLogger().warn(
        { service: "ingestion-queue" },
        "Queue connection error",
      ),
    );
  }
  return queue;
}

export function dispatchKey(name: NotebookDispatch["name"], id: string) {
  return `${name}-${id}`;
}

export function studioQueue() {
  if (!studio) {
    studio = new Queue(STUDIO_QUEUE, {
      connection: redisClient(),
      telemetry: queueTelemetry,
    });
    studio.on("error", () =>
      appLogger().warn({ service: "studio-queue" }, "Queue connection error"),
    );
  }
  return studio;
}

export async function deliverDispatch(
  tenantId: string,
  notebookId: string,
  key: string,
) {
  const entry = await withTenant(tenantId, (tx) => dispatchRepo.get(tx, key));
  if (!entry)
    throw new AppError(
      "NOT_FOUND",
      "The requested operation was not found.",
      404,
    );

  const job = dispatchSchema.parse(entry.payload);
  if (job.data.notebookId !== notebookId || job.data.tenantId !== tenantId) {
    throw new AppError(
      "NOT_FOUND",
      "The requested operation was not found.",
      404,
    );
  }
  if (entry.completedAt) return;

  try {
    if (job.name === "delete-source") {
      await Promise.all([
        objectStorage().deleteObject("quarantine", job.data),
        objectStorage().deleteObject("verified", job.data),
      ]);
    } else if (job.name === "delete-artifact-audio") {
      await objectStorage().deleteArtifactAudio(job.data);
    } else if (job.name === "generate-artifact") {
      await studioQueue().add(job.name, job.data, {
        ...studioRetry,
        jobId: key,
      });
    } else {
      await ingestionQueue().add(job.name, job.data, {
        ...ingestionRetry,
        jobId: key,
      });
    }
  } catch {
    throw new AppError(
      "PROVIDER_UNAVAILABLE",
      "Handoff is temporarily unavailable. Retry this operation.",
      503,
    );
  }
  await withTenant(tenantId, (tx) => dispatchRepo.complete(tx, key));
}
