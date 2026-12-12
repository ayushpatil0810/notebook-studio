import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { afterAll, expect, test } from "vitest";
import {
  authSchema,
  createAuthDatabase,
  requireAuthDatabaseUrl,
} from "../src/auth-database.js";
import { databaseFixtures } from "./database-fixtures.js";

const fixture = databaseFixtures();
const identity = createAuthDatabase();
const unscoped = postgres(requireAuthDatabaseUrl(), { max: 1 });

afterAll(async () => {
  await Promise.all([identity.close(), unscoped.end(), fixture.cleanup()]);
});

test("identity provisioning is atomic and identity records require the restricted scope", async () => {
  const [record] = await identity.withIdentity((tx) =>
    tx
      .insert(authSchema.user)
      .values({
        name: "Fixture identity",
        email: `${randomUUID()}@example.test`,
      })
      .returning(),
  );
  if (!record) throw new Error("Expected the identity fixture to be created.");
  try {
    expect(
      await fixture.migrator`SELECT name FROM tenants WHERE id = ${record.workspaceTenantId}`,
    ).toEqual([{ name: "Fixture identity" }]);
    expect(
      await unscoped`SELECT id FROM auth_identity."user" WHERE id = ${record.id}`,
    ).toHaveLength(0);
    await expect(
      fixture.runtime`SELECT id FROM auth_identity."user"`,
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      unscoped`SELECT id FROM public.notebooks`,
    ).rejects.toMatchObject({ code: "42501" });
  } finally {
    await identity.withIdentity(async (tx) => {
      await tx.delete(authSchema.user).where(eq(authSchema.user.id, record.id));
    });
    await fixture.migrator`DELETE FROM tenants WHERE id = ${record.workspaceTenantId}`;
  }
});
