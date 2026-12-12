import { expect, test } from "vitest";
import {
  dispatchRepo,
  workspaceTokenQuota,
} from "../src/repositories/dispatches.js";
import { notebooksRepo } from "../src/repositories/notebooks.js";
import { repositoryFixtures } from "./repository-fixtures.js";

const { withTenant, tenantA, tenantB, notebookA } = repositoryFixtures();

test("a purge handoff survives notebook deletion and cannot be read by a different tenant", async () => {
  const key = `purge-notebook-${notebookA}`;
  await withTenant(tenantA, async (tx) => {
    await dispatchRepo.record(tx, key, {
      name: "purge-notebook",
      data: { tenantId: tenantA, notebookId: notebookA },
    });
    await notebooksRepo.remove(tx, notebookA);
  });
  await expect(
    withTenant(tenantB, (tx) => dispatchRepo.get(tx, key)),
  ).resolves.toBeUndefined();
  await expect(
    withTenant(tenantA, (tx) => dispatchRepo.get(tx, key)),
  ).resolves.toMatchObject({ completedAt: null });
  await withTenant(tenantA, (tx) => dispatchRepo.complete(tx, key));
  const delivered = await withTenant(tenantA, (tx) =>
    dispatchRepo.get(tx, key),
  );
  expect(delivered?.completedAt).toBeInstanceOf(Date);
});

test("a scoped transaction can read its quota without accessing the tenant registry", async () => {
  await expect(withTenant(tenantA, workspaceTokenQuota)).resolves.toBe(
    2_000_000,
  );
});
