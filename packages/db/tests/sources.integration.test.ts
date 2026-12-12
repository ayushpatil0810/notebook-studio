import { expect, test } from "vitest";
import { sourcesRepo } from "../src/repositories/sources.js";
import { repositoryFixtures } from "./repository-fixtures.js";

const { withTenant, tenantA, tenantB, notebookA } = repositoryFixtures();

test("source creation allocates distinct ordinals under concurrent writes", async () => {
  const records = await Promise.all(
    ["First", "Second"].map((title) =>
      withTenant(tenantA, (tx) =>
        sourcesRepo.create(tx, notebookA, { type: "markdown", title }),
      ),
    ),
  );
  expect(records.map((record) => record.sourceOrdinal).sort()).toEqual([1, 2]);
  await expect(
    withTenant(tenantB, (tx) => sourcesRepo.list(tx, notebookA)),
  ).resolves.toEqual([]);
  await expect(
    withTenant(tenantB, (tx) =>
      sourcesRepo.create(tx, notebookA, { type: "markdown", title: "Foreign" }),
    ),
  ).rejects.toMatchObject({ code: "NOT_FOUND" });
});
