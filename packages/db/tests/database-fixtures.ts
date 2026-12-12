import { randomUUID } from "node:crypto";
import postgres from "postgres";
import { databaseUrl } from "../src/database-url.js";

const loopbackHosts = new Set(["localhost", "127.0.0.1", "[::1]"]);

function testUrl(
  key: "DATABASE_URL" | "DATABASE_MIGRATOR_URL",
  role: "app_user" | "db_migrator",
) {
  const testKey = `RLS_TEST_${key}`;
  const explicit = process.env[testKey];
  if (explicit !== undefined) return databaseUrl(testKey, role, explicit);

  const localUrl = databaseUrl(key, role);
  if (!loopbackHosts.has(new URL(localUrl).hostname)) {
    throw new Error(`Set ${testKey} to a dedicated test database URL.`);
  }
  return localUrl;
}

export function databaseFixtures() {
  const appUrl = testUrl("DATABASE_URL", "app_user");
  const migratorUrl = testUrl("DATABASE_MIGRATOR_URL", "db_migrator");
  const runtime = postgres(appUrl, { max: 1 });
  const migrator = postgres(migratorUrl, { max: 1 });
  const tenantA = randomUUID();
  const tenantB = randomUUID();
  const notebookA = randomUUID();
  const notebookB = randomUUID();

  async function seed() {
    await migrator`INSERT INTO tenants (id, name) VALUES (${tenantA}, 'fixture a'), (${tenantB}, 'fixture b')`;
    for (const [tenantId, notebookId] of [
      [tenantA, notebookA],
      [tenantB, notebookB],
    ] as const) {
      await runtime.begin(async (tx) => {
        await tx`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;
        await tx`INSERT INTO notebooks (id, tenant_id, user_id, title)
          VALUES (${notebookId}, ${tenantId}, 'fixture-user', 'fixture notebook')`;
      });
    }
  }

  async function cleanup() {
    try {
      for (const tenantId of [tenantA, tenantB]) {
        await migrator.begin(async (tx) => {
          await tx`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;
          await tx`DELETE FROM usage_ledger WHERE tenant_id = ${tenantId}`;
          await tx`DELETE FROM tenants WHERE id = ${tenantId}`;
        });
      }
    } finally {
      await Promise.all([runtime.end(), migrator.end()]);
    }
  }

  return {
    appUrl,
    runtime,
    migrator,
    tenantA,
    tenantB,
    notebookA,
    notebookB,
    seed,
    cleanup,
  };
}
