import { loadEnv } from "@repo/shared/env";

const env = loadEnv();
if (!process.argv.includes("--check-env")) {
  const { createIngestionRuntime } = await import("./runtime.js");
  const { createStudioRuntime } = await import("./studio/runtime.js");
  const runtime = createIngestionRuntime(env);
  const studio = createStudioRuntime(env);
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try {
      await Promise.all([runtime.close(), studio.close()]);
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
    ]);
  } catch {
    process.exitCode = 1;
    console.error(JSON.stringify({ event: "worker.start_failed" }));
    await stop();
  }
}
