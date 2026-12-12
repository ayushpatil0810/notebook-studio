import { expect, test } from "vitest";
import { usageRepo } from "../src/repositories/usage.js";
import { repositoryFixtures } from "./repository-fixtures.js";

const { withTenant, tenantA, tenantB, notebookA } = repositoryFixtures();

test("usage totals sum only events from the current tenant and time window", async () => {
  await withTenant(tenantA, (tx) =>
    usageRepo.record(tx, {
      notebookId: notebookA,
      userId: "fixture-user",
      operation: "chat",
      provider: "fixture",
      model: "fixture",
      inputTokens: 42,
      outputTokens: 10,
      estimatedCostMicroUsd: 5,
    }),
  );
  await expect(
    withTenant(tenantA, (tx) => usageRepo.totalsSince(tx, new Date(0))),
  ).resolves.toMatchObject({ inputTokens: 42n, estimatedCostMicroUsd: 5n });
  await expect(
    withTenant(tenantB, (tx) => usageRepo.totalsSince(tx, new Date(0))),
  ).resolves.toMatchObject({ inputTokens: 0n });
  await expect(
    withTenant(tenantA, (tx) =>
      usageRepo.totalsSince(tx, new Date("2100-01-01")),
    ),
  ).resolves.toMatchObject({ inputTokens: 0n });
});
