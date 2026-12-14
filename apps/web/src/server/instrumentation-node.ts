import { requireAuthDatabaseUrl } from "@repo/db/auth";
import { startTelemetry } from "@repo/shared/telemetry-node";
import { webEnv } from "./env";

export function registerNodeTelemetry() {
  requireAuthDatabaseUrl();
  const telemetry = startTelemetry("notebook-web", webEnv());
  process.once("SIGTERM", () => void telemetry.shutdown());
  process.once("SIGINT", () => void telemetry.shutdown());
}
