import { expect, test } from "vitest";
import { artifactsRepo } from "../src/repositories/artifacts.js";
import { repositoryFixtures } from "./repository-fixtures.js";

const { withTenant, tenantA, tenantB, notebookA } = repositoryFixtures();

test("only the artifact tenant can read and update a generated artifact", async () => {
  const artifact = await withTenant(tenantA, (tx) =>
    artifactsRepo.create(tx, notebookA, {
      userId: "fixture-user",
      type: "faq",
      title: "FAQ",
      sourceSnapshotIds: [],
      promptVersion: "fixture",
    }),
  );
  await expect(
    withTenant(tenantA, (tx) =>
      artifactsRepo.findById(tx, notebookA, artifact.id),
    ),
  ).resolves.toEqual(artifact);
  await expect(
    withTenant(tenantB, (tx) =>
      artifactsRepo.update(tx, notebookA, artifact.id, { status: "failed" }),
    ),
  ).resolves.toBeUndefined();
  await expect(
    withTenant(tenantA, (tx) =>
      artifactsRepo.update(tx, notebookA, artifact.id, { status: "ready" }),
    ),
  ).resolves.toMatchObject({ status: "ready" });
});
