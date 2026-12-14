import {
  PHASE_DEVELOPMENT_SERVER,
  PHASE_PRODUCTION_SERVER,
} from "next/constants.js";

export default async function nextConfig(phase) {
  if (phase === PHASE_DEVELOPMENT_SERVER || phase === PHASE_PRODUCTION_SERVER) {
    const { loadEnv } = await import("@repo/shared/env");
    loadEnv();
    const { requireAuthDatabaseUrl } = await import("@repo/db/auth");
    requireAuthDatabaseUrl();
  }

  return { serverExternalPackages: ["@repo/shared", "ioredis"] };
}
