import { loadEnv } from "@repo/shared/env";
import { startTelemetry } from "@repo/shared/telemetry-node";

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
  const { createIngestionRuntime } = await import("./runtime.js");
  const { createStudioRuntime } = await import("./studio/runtime.js");
  const runtime = createIngestionRuntime(env);
  const studio = createStudioRuntime(env);
  const evals = env.GROUNDING_EVAL_ENABLED
    ? (await import("./queues/evals.js")).createEvalRuntime(
        env,
        telemetry.flush,
      )
    : undefined;
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try {
      const results = await Promise.allSettled([
        runtime.close(),
        studio.close(),
        evals?.close(),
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
    await Promise.all([
      runtime.worker.waitUntilReady(),
      studio.worker.waitUntilReady(),
      evals?.ready(),
    ]);
  } catch {
    process.exitCode = 1;
    console.error(JSON.stringify({ event: "worker.start_failed" }));
    await stop();
  }
}
