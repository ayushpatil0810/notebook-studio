import { createMonthlyUsage, withTenant } from "@repo/db";
import { appLogger } from "./logger";
import { redisClient } from "./redis";

let counters: ReturnType<typeof createMonthlyUsage> | undefined;

export function monthlyUsage() {
  counters ??= createMonthlyUsage(redisClient(), withTenant, () =>
    appLogger().warn("Monthly usage cache unavailable"),
  );
  return counters;
}
