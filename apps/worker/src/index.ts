import { loadEnv } from "@repo/shared/env";
import { startTelemetry } from "@repo/shared/telemetry-node";
import { startHealth } from "./health.js";

const env = loadEnv();
if (process.argv.includes("--grounding-once")) {
  const telemetry = startTelemetry("notebook-grounding", env);
  try {
    const { runGrounding } = await import("./queues/grounding.js");
    const report = await runGrounding(env, telemetry.flush);
    if (report.failed.length) process.exitCode = 1;
  } catch {
    process.exitCode = 1;
    console.error(JSON.stringify({ event: "eval.run_failed" }));
  } finally {
    await telemetry.shutdown();
  }
} else if (!process.argv.includes("--check-env")) {
  const telemetry = startTelemetry("notebook-worker", env);
  const pools: Array<{
    isReady(): boolean;
    ready(): Promise<unknown>;
    close(): Promise<void>;
  }> = [];
  let closeHealth: (() => Promise<void>) | undefined;
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try {
      const results = await Promise.allSettled([
        closeHealth?.(),
        ...pools.map((pool) => pool.close()),
      ]);
      await telemetry.shutdown();
      if (results.some(({ status }) => status === "rejected"))
        throw new Error("Worker shutdown failed.");
    } catch {
      process.exitCode = 1;
      console.error(JSON.stringify({ event: "worker.shutdown_failed" }));
    }
  };
  process.once("SIGINT", () => {
    void stop();
  });
  process.once("SIGTERM", () => {
    void stop();
  });
  try {
    const pool = env.WORKER_POOL;
    if (pool === "all" || pool === "ingestion") {
      const { createIngestionRuntime } = await import("./runtime.js");
      if (stopping) returnWorkerStart();
      const runtime = createIngestionRuntime(env);
      pools.push({ ...runtime, ready: () => runtime.worker.waitUntilReady() });
    }
    if (pool === "all" || pool === "studio") {
      const { createStudioRuntime } = await import("./studio/runtime.js");
      if (stopping) returnWorkerStart();
      const runtime = createStudioRuntime(env);
      pools.push({ ...runtime, ready: () => runtime.worker.waitUntilReady() });
    }
    if ((pool === "all" || pool === "evals") && env.GROUNDING_EVAL_ENABLED) {
      const { createEvalRuntime } = await import("./queues/evals.js");
      if (stopping) returnWorkerStart();
      pools.push(createEvalRuntime(env, telemetry.flush));
    }
    await Promise.all(pools.map((runtime) => runtime.ready()));
    if (!stopping && env.NODE_ENV === "production") {
      closeHealth = await startHealth(pools.map(({ isReady }) => isReady));
      if (stopping) await closeHealth();
    }
  } catch {
    if (!stopping) {
      process.exitCode = 1;
      console.error(JSON.stringify({ event: "worker.start_failed" }));
      await stop();
    }
  }
}

function returnWorkerStart(): never {
  throw new Error("Worker shutdown started.");
}
