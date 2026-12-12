import { and, eq, gte, sum } from "drizzle-orm";
import { usageLedger } from "../schema.js";
import type { DbTransaction } from "../with-tenant.js";
import { requireInserted } from "./require-inserted.js";

type UsageInput = Omit<
  typeof usageLedger.$inferInsert,
  "id" | "tenantId" | "createdAt"
>;

export const usageRepo = {
  async record(tx: DbTransaction, input: UsageInput) {
    return requireInserted(
      await tx
        .insert(usageLedger)
        .values({ ...input, tenantId: tx.tenantId })
        .returning(),
    );
  },

  async totalsSince(tx: DbTransaction, since: Date) {
    const [totals] = await tx
      .select({
        inputTokens: sum(usageLedger.inputTokens),
        cachedInputTokens: sum(usageLedger.cachedInputTokens),
        outputTokens: sum(usageLedger.outputTokens),
        audioSeconds: sum(usageLedger.audioSeconds),
        estimatedCostMicroUsd: sum(usageLedger.estimatedCostMicroUsd),
      })
      .from(usageLedger)
      .where(
        and(
          eq(usageLedger.tenantId, tx.tenantId),
          gte(usageLedger.createdAt, since),
        ),
      );

    return {
      inputTokens: BigInt(totals?.inputTokens ?? 0),
      cachedInputTokens: BigInt(totals?.cachedInputTokens ?? 0),
      outputTokens: BigInt(totals?.outputTokens ?? 0),
      audioSeconds: BigInt(totals?.audioSeconds ?? 0),
      estimatedCostMicroUsd: BigInt(totals?.estimatedCostMicroUsd ?? 0),
    };
  },
};
