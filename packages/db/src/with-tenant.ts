import { AppError } from "@repo/shared/errors";
import { inSpan } from "@repo/shared/telemetry";
import { sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { z } from "zod";
import { databaseUrl } from "./database-url.js";
import * as schema from "./schema.js";

type Database = PostgresJsDatabase<typeof schema>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type DbTransaction = Transaction & { readonly tenantId: string };

const tenantIdSchema = z.string().uuid();

export function createTenantDatabase(
  url: string = databaseUrl("DATABASE_URL", "app_user"),
) {
  const client = postgres(databaseUrl("DATABASE_URL", "app_user", url), {
    prepare: false,
  });
  const db = drizzle(client, { schema });

  function withTenant<T>(
    tenantId: string,
    fn: (tx: DbTransaction) => Promise<T>,
  ): Promise<T> {
    const parsed = tenantIdSchema.safeParse(tenantId);
    if (!parsed.success) {
      return Promise.reject(
        new AppError("VALIDATION_ERROR", "Invalid tenant ID.", 400),
      );
    }

    const id = parsed.data.toLowerCase();
    return inSpan("postgres.tenant_transaction", (span) => {
      span.setAttribute("db.system.name", "postgresql");
      return db.transaction(async (tx) => {
        const [scope] = await tx.execute<{ tenantId: string }>(sql`
        SELECT pg_catalog.set_config('app.current_tenant_id', ${id}, true) AS "tenantId"
        FROM pg_catalog.pg_roles
        WHERE rolname = current_user AND current_user = 'app_user' AND session_user = 'app_user'
          AND NOT rolsuper AND NOT rolbypassrls
          AND NOT pg_catalog.pg_has_role('db_migrator', 'MEMBER')
      `);
        if (scope?.tenantId !== id) {
          throw new AppError(
            "FORBIDDEN",
            "The database runtime role must be restricted.",
          );
        }
        return fn(Object.assign(tx, { tenantId: id }));
      });
    });
  }

  return { withTenant, close: () => client.end() };
}

let runtime: ReturnType<typeof createTenantDatabase> | undefined;

export function withTenant<T>(
  tenantId: string,
  fn: (tx: DbTransaction) => Promise<T>,
): Promise<T> {
  runtime ??= createTenantDatabase();
  return runtime.withTenant(tenantId, fn);
}
