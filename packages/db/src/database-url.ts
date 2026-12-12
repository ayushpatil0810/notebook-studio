import { z } from "zod";

const postgresUrl = z
  .string()
  .url()
  .regex(/^postgres(?:ql)?:\/\//i);

export function databaseUrl(
  key: string,
  role: "app_user" | "db_migrator" | "auth_runtime",
  value: string | undefined = process.env[key],
): string {
  const parsed = postgresUrl.safeParse(value);
  if (!parsed.success || new URL(parsed.data).username !== role) {
    throw new Error(`Configure ${key} with a PostgreSQL URL for ${role}.`);
  }
  return parsed.data;
}
