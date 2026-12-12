import { expect, test } from "vitest";
import { chunksRepo } from "../src/repositories/chunks.js";
import { sourcesRepo } from "../src/repositories/sources.js";
import { repositoryFixtures } from "./repository-fixtures.js";

const { withTenant, tenantA, tenantB, notebookA } = repositoryFixtures();

test("a failed replacement leaves the previous chunks and stable citation codes intact", async () => {
  const source = await withTenant(tenantA, (tx) =>
    sourcesRepo.create(tx, notebookA, { type: "markdown", title: "Chunks" }),
  );
  await withTenant(tenantA, (tx) =>
    chunksRepo.replace(tx, notebookA, source.id, [
      { content: "Original", tokenCount: 1 },
    ]),
  );
  await expect(
    withTenant(tenantA, (tx) =>
      chunksRepo.replace(tx, notebookA, source.id, [
        { content: "Invalid embedding", tokenCount: 1, embedding: [1] },
      ]),
    ),
  ).rejects.toThrow();
  const chunks = await withTenant(tenantA, (tx) =>
    chunksRepo.list(tx, notebookA, source.id),
  );
  expect(chunks).toMatchObject([{ chunkCode: "S1-C1", content: "Original" }]);
  await expect(
    withTenant(tenantB, (tx) => chunksRepo.list(tx, notebookA, source.id)),
  ).resolves.toEqual([]);
});
