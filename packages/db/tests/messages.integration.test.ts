import { expect, test } from "vitest";
import { messagesRepo } from "../src/repositories/messages.js";
import { repositoryFixtures } from "./repository-fixtures.js";

const { withTenant, tenantA, tenantB, notebookA } = repositoryFixtures();

test("a saved message is visible only to its notebook tenant", async () => {
  const message = await withTenant(tenantA, (tx) =>
    messagesRepo.append(tx, notebookA, {
      userId: "fixture-user",
      role: "assistant",
      content: "Stored fixture",
      activeSourceIds: [],
      citations: [],
    }),
  );
  await expect(
    withTenant(tenantA, (tx) => messagesRepo.list(tx, notebookA)),
  ).resolves.toEqual([message]);
  await expect(
    withTenant(tenantB, (tx) => messagesRepo.list(tx, notebookA)),
  ).resolves.toEqual([]);
});
