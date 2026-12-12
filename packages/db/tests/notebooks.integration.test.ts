import { expect, test } from "vitest";
import { notebooksRepo } from "../src/repositories/notebooks.js";
import { repositoryFixtures } from "./repository-fixtures.js";

const { withTenant, tenantA, tenantB } = repositoryFixtures();

test("notebook CRUD and owner listing stay within the active tenant", async () => {
  const notebook = await withTenant(tenantA, (tx) =>
    notebooksRepo.create(tx, { userId: "new-user", title: "Draft" }),
  );
  await expect(
    withTenant(tenantA, (tx) => notebooksRepo.list(tx, "new-user")),
  ).resolves.toEqual([notebook]);
  await expect(
    withTenant(tenantB, (tx) => notebooksRepo.findById(tx, notebook.id)),
  ).resolves.toBeUndefined();
  await expect(
    withTenant(tenantB, (tx) =>
      notebooksRepo.update(tx, notebook.id, { title: "Wrong tenant" }),
    ),
  ).resolves.toBeUndefined();
  await expect(
    withTenant(tenantA, (tx) =>
      notebooksRepo.update(tx, notebook.id, { title: "Updated" }),
    ),
  ).resolves.toMatchObject({ title: "Updated" });
  await expect(
    withTenant(tenantA, (tx) => notebooksRepo.remove(tx, notebook.id)),
  ).resolves.toEqual({ id: notebook.id });
});
