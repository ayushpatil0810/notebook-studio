import { AppError } from "@repo/shared/errors";
import { workspaceTokenQuota } from "./repositories/dispatches.js";
import { usageRepo } from "./repositories/usage.js";
import type { createTenantDatabase, DbTransaction } from "./with-tenant.js";

type CounterKind = "tokens" | "audio_seconds";
type WithTenant = ReturnType<typeof createTenantDatabase>["withTenant"];
type UsageRedis = {
  get(key: string): Promise<string | null>;
  eval(script: string, keys: number, ...args: string[]): Promise<unknown>;
};

// Concurrent refreshes may complete out of order. Ledger totals only increase within a month.
const keepHigherTotal = `
local current = redis.call('GET', KEYS[1])
local proposed = ARGV[1]
if not current or not string.match(current, '^%d+$') or
   #current < #proposed or (#current == #proposed and current < proposed) then
  redis.call('SET', KEYS[1], proposed, 'EXAT', ARGV[2])
end
`;

function monthWindow(now = new Date()) {
  return {
    start: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1)),
    expires: Math.floor(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 2) / 1000,
    ),
  };
}

function counterKey(tenantId: string, month: Date, kind: CounterKind) {
  return `quota:${tenantId}:${month.toISOString().slice(0, 7)}:${kind}`;
}

export function createMonthlyUsage(
  redis: UsageRedis,
  db: WithTenant,
  warn: () => void,
) {
  async function cached(tenantId: string, month: Date, kind: CounterKind) {
    try {
      const value = await redis.get(counterKey(tenantId, month, kind));
      return value && /^\d+$/u.test(value) ? BigInt(value) : 0n;
    } catch {
      warn();
      return 0n;
    }
  }

  async function refresh(tenantId: string) {
    try {
      const { start, expires } = monthWindow();
      const usage = await db(tenantId, (tx) =>
        usageRepo.totalsSince(tx, start),
      );
      await Promise.all([
        redis.eval(
          keepHigherTotal,
          1,
          counterKey(tenantId, start, "tokens"),
          String(usage.inputTokens + usage.outputTokens),
          String(expires),
        ),
        redis.eval(
          keepHigherTotal,
          1,
          counterKey(tenantId, start, "audio_seconds"),
          String(usage.audioSeconds),
          String(expires),
        ),
      ]);
    } catch {
      warn();
    }
  }

  return { cached, refresh };
}

export type MonthlyUsage = ReturnType<typeof createMonthlyUsage>;

export async function requireTokenQuota(
  tx: DbTransaction,
  counters?: MonthlyUsage,
) {
  const { start } = monthWindow();
  const limit = await workspaceTokenQuota(tx);
  const cached = (await counters?.cached(tx.tenantId, start, "tokens")) ?? 0n;
  // A cache miss or stale-low value must still consult the authoritative ledger.
  const used =
    cached >= BigInt(limit)
      ? cached
      : await usageRepo
          .totalsSince(tx, start)
          .then(({ inputTokens, outputTokens }) => inputTokens + outputTokens);
  if (used >= BigInt(limit)) {
    throw new AppError(
      "QUOTA_EXCEEDED",
      "Monthly token quota reached for your workspace.",
      429,
      {
        limit,
        used: Number(used),
      },
    );
  }
}
