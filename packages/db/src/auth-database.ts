import { AppError } from "@repo/shared/errors";
import { sql } from "drizzle-orm";
import { drizzle, type PostgresJsDatabase } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { authSchema, IDENTITY_TENANT_ID } from "./auth-schema.js";
import { databaseUrl } from "./database-url.js";

export { authSchema } from "./auth-schema.js";

type IdentityDatabase = PostgresJsDatabase<typeof authSchema>;
export type AuthTransaction = Parameters<
  Parameters<IdentityDatabase["transaction"]>[0]
>[0];

export function requireAuthDatabaseUrl(): string {
  return databaseUrl("AUTH_DATABASE_URL", "auth_runtime");
}

export function createAuthDatabase(url = requireAuthDatabaseUrl()) {
  const client = postgres(
    databaseUrl("AUTH_DATABASE_URL", "auth_runtime", url),
    { prepare: false },
  );
  const db = drizzle(client, { schema: authSchema });
  return {
    withIdentity<T>(fn: (tx: AuthTransaction) => Promise<T>): Promise<T> {
      return db.transaction(async (tx) => {
        const [scope] = await tx.execute<{ tenantId: string }>(sql`
          SELECT pg_catalog.set_config('app.current_tenant_id', ${IDENTITY_TENANT_ID}, true) AS "tenantId"
          FROM pg_catalog.pg_roles
          WHERE rolname = current_user AND current_user = 'auth_runtime' AND session_user = 'auth_runtime'
            AND NOT rolsuper AND NOT rolbypassrls
            AND NOT pg_catalog.pg_has_role('db_migrator', 'MEMBER')
            AND NOT pg_catalog.pg_has_role('app_user', 'MEMBER')
        `);
        if (scope?.tenantId !== IDENTITY_TENANT_ID) {
          throw new AppError(
            "FORBIDDEN",
            "The identity database role must be restricted.",
          );
        }
        return fn(tx);
      });
    },
    close: () => client.end(),
  };
}
