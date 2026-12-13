import { loadEnv } from "@repo/shared/env";

const env = loadEnv();
if (!process.argv.includes("--check-env")) {
  const { createIngestionRuntime } = await import("./runtime.js");
  const runtime = createIngestionRuntime(env);
  let stopping = false;
  const stop = async () => {
    if (stopping) return;
    stopping = true;
    try {
      await runtime.close();
    } catch {
      process.exitCode = 1;
      console.error(JSON.stringify({ event: "ingestion.shutdown_failed" }));
    }
  };
  process.once("SIGINT", () => {
    void stop();
  });
  process.once("SIGTERM", () => {
    void stop();
  });
  try {
    await runtime.worker.waitUntilReady();
  } catch {
    process.exitCode = 1;
    console.error(JSON.stringify({ event: "ingestion.start_failed" }));
    await stop();
  }
}
