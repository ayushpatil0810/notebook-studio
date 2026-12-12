import { eq } from "drizzle-orm";
import { afterAll, beforeAll, expect, test, vi } from "vitest";
import { notebooks } from "../src/schema.js";
import { createTenantDatabase } from "../src/with-tenant.js";
import { databaseFixtures } from "./database-fixtures.js";

const fixture = databaseFixtures();
const { withTenant, close } = createTenantDatabase(fixture.appUrl);

beforeAll(fixture.seed);
afterAll(async () => {
  await Promise.all([close(), fixture.cleanup()]);
});

test("withTenant validates and normalizes the tenant ID", async () => {
  const callback = vi.fn(async () => undefined);
  await expect(withTenant("invalid", callback)).rejects.toMatchObject({
    code: "VALIDATION_ERROR",
  });
  expect(callback).not.toHaveBeenCalled();
  await expect(
    withTenant(fixture.tenantA.toUpperCase(), async (tx) => tx.tenantId),
  ).resolves.toBe(fixture.tenantA);
});

test("withTenant isolates concurrent scopes and rolls back failed work", async () => {
  const [first, second] = await Promise.all(
    [fixture.tenantA, fixture.tenantB].map((tenantId) =>
      withTenant(tenantId, (tx) =>
        tx.select({ id: notebooks.id }).from(notebooks),
      ),
    ),
  );
  expect(first).toEqual([{ id: fixture.notebookA }]);
  expect(second).toEqual([{ id: fixture.notebookB }]);

  await expect(
    withTenant(fixture.tenantA, async (tx) => {
      await tx
        .update(notebooks)
        .set({ title: "rolled back" })
        .where(eq(notebooks.id, fixture.notebookA));
      throw new Error("fixture rollback");
    }),
  ).rejects.toThrow("fixture rollback");
  const [record] = await withTenant(fixture.tenantA, (tx) =>
    tx.select().from(notebooks).where(eq(notebooks.id, fixture.notebookA)),
  );
  expect(record?.title).toBe("fixture notebook");
});
