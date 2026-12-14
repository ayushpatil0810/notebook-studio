import {
  PHASE_DEVELOPMENT_SERVER,
  PHASE_PRODUCTION_SERVER,
} from "next/constants.js";
import { fileURLToPath, URL } from "node:url";

export default async function nextConfig(phase) {
  if (phase === PHASE_DEVELOPMENT_SERVER || phase === PHASE_PRODUCTION_SERVER) {
    const { loadEnv } = await import("@repo/shared/env");
    loadEnv();
    const { requireAuthDatabaseUrl } = await import("@repo/db/auth");
    requireAuthDatabaseUrl();
  }

  return {
    output: "standalone",
    outputFileTracingRoot: fileURLToPath(new URL("../../", import.meta.url)),
    serverExternalPackages: ["@repo/shared", "ioredis"],
  };
}
