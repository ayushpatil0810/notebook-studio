import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { databaseFixtures } from "./database-fixtures.js";

const {
  runtime,
  migrator,
  tenantA,
  tenantB,
  notebookA,
  notebookB,
  seed,
  cleanup,
} = databaseFixtures();

beforeAll(seed);
afterAll(cleanup);

describe("PostgreSQL tenant isolation", () => {
  test("uses distinct restricted roles and forces row security on the seven tenant tables", async () => {
    const [app] =
      await runtime`SELECT current_user AS name, rolsuper, rolbypassrls
      FROM pg_roles WHERE rolname = current_user`;
    const [owner] =
      await migrator`SELECT current_user AS name, rolsuper, rolbypassrls
      FROM pg_roles WHERE rolname = current_user`;
    expect(app).toEqual({
      name: "app_user",
      rolsuper: false,
      rolbypassrls: false,
    });
    expect(owner).toEqual({
      name: "db_migrator",
      rolsuper: false,
      rolbypassrls: false,
    });

    const protectedTables =
      await runtime`SELECT table_name FROM information_schema.tables
      JOIN pg_namespace n ON n.nspname = table_schema
      JOIN pg_class c ON c.relnamespace = n.oid AND c.relname = table_name
      WHERE table_schema = 'public' AND c.relrowsecurity AND c.relforcerowsecurity
      ORDER BY table_name`;
    expect(protectedTables.map(({ table_name }) => table_name)).toEqual([
      "artifacts",
      "context_caches",
      "messages",
      "notebook_dispatches",
      "notebooks",
      "source_chunks",
      "sources",
      "usage_ledger",
    ]);
    await expect(runtime`SELECT id FROM tenants`).rejects.toMatchObject({
      code: "42501",
    });
  });

  test("returns no rows and rejects writes without a tenant, including after pool reuse", async () => {
    await runtime.begin(async (tx) => {
      await tx`SELECT set_config('app.current_tenant_id', ${tenantA}, true)`;
      expect(
        await tx`SELECT id FROM notebooks WHERE id = ${notebookA}`,
      ).toHaveLength(1);
    });
    expect(
      await runtime`SELECT id FROM notebooks WHERE id IN (${notebookA}, ${notebookB})`,
    ).toHaveLength(0);
    await expect(runtime`INSERT INTO notebooks (tenant_id, user_id, title)
      VALUES (${tenantA}, 'fixture-user', 'unscoped fixture')`).rejects.toMatchObject(
      { code: "42501" },
    );
  });

  test("restricts reads, updates, and deletes to the active tenant", async () => {
    await runtime.begin(async (tx) => {
      await tx`SELECT set_config('app.current_tenant_id', ${tenantA}, true)`;
      expect(
        await tx`SELECT id FROM notebooks WHERE id IN (${notebookA}, ${notebookB})`,
      ).toEqual([{ id: notebookA }]);
      expect(
        await tx`UPDATE notebooks SET title = 'cross-tenant fixture' WHERE id = ${notebookB} RETURNING id`,
      ).toHaveLength(0);
      expect(
        await tx`DELETE FROM notebooks WHERE id = ${notebookB} RETURNING id`,
      ).toHaveLength(0);
    });
  });

  test("rejects a cross-tenant insert and reassignment of an existing row", async () => {
    await expect(
      runtime.begin(async (tx) => {
        await tx`SELECT set_config('app.current_tenant_id', ${tenantA}, true)`;
        await tx`INSERT INTO notebooks (tenant_id, user_id, title) VALUES (${tenantB}, 'fixture-user', 'wrong tenant')`;
      }),
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      runtime.begin(async (tx) => {
        await tx`SELECT set_config('app.current_tenant_id', ${tenantA}, true)`;
        await tx`UPDATE notebooks SET tenant_id = ${tenantB} WHERE id = ${notebookA}`;
      }),
    ).rejects.toMatchObject({ code: "42501" });
  });

  test("rejects a child row pointing at another tenant's notebook", async () => {
    await expect(
      runtime.begin(async (tx) => {
        await tx`SELECT set_config('app.current_tenant_id', ${tenantA}, true)`;
        await tx`INSERT INTO sources (tenant_id, notebook_id, source_ordinal, type, title)
        VALUES (${tenantA}, ${notebookB}, 1, 'markdown', 'wrong notebook')`;
      }),
    ).rejects.toMatchObject({ code: "23503" });
  });

  test("allows inserting usage while keeping existing usage rows immutable to the app", async () => {
    const [usage] = await runtime.begin(async (tx) => {
      await tx`SELECT set_config('app.current_tenant_id', ${tenantA}, true)`;
      return tx<
        { id: string }[]
      >`INSERT INTO usage_ledger (tenant_id, user_id, operation, provider, model)
        VALUES (${tenantA}, 'fixture-user', 'chat', 'fixture', 'fixture') RETURNING id`;
    });
    expect(usage?.id).toBeDefined();
    await expect(
      runtime`UPDATE usage_ledger SET input_tokens = 10 WHERE id = ${usage?.id ?? ""}`,
    ).rejects.toMatchObject({ code: "42501" });
    await expect(
      runtime`DELETE FROM usage_ledger WHERE id = ${usage?.id ?? ""}`,
    ).rejects.toMatchObject({ code: "42501" });
  });
});
