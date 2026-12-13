import { randomBytes, randomUUID } from "node:crypto";
import { authSchema, createAuthDatabase } from "@repo/db/auth";
import { eq } from "drizzle-orm";
import postgres from "postgres";
import { handleAuth, requireSession } from "../src/server/auth";

export const liveEnabled = process.env.WEB_INTEGRATION === "1";

export function configureLiveWeb() {
  const defaults = {
    NODE_ENV: "test",
    APP_URL: "http://127.0.0.1:3000",
    BETTER_AUTH_URL: "http://127.0.0.1:3000",
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
    CACHE_DELIMITER_SECRET: randomBytes(32).toString("hex"),
    DATABASE_URL:
      "postgresql://app_user:app_dev_password@127.0.0.1:5432/notebook_studio",
    AUTH_DATABASE_URL:
      "postgresql://auth_runtime:auth_dev_password@127.0.0.1:5432/notebook_studio",
    DATABASE_MIGRATOR_URL:
      "postgresql://db_migrator:migrator_dev_password@127.0.0.1:5432/notebook_studio",
    REDIS_URL: "redis://127.0.0.1:6379",
    S3_ENDPOINT: "http://127.0.0.1:9000",
    S3_REGION: "us-east-1",
    S3_BUCKET: "notebook-studio-dev",
    S3_ACCESS_KEY_ID: "minioadmin",
    S3_SECRET_ACCESS_KEY: "minioadmin",
    S3_FORCE_PATH_STYLE: "true",
    SSRF_EGRESS_PROXY_URL: "http://127.0.0.1:4750",
    GUARDRAIL_PROVIDER: "mock",
    LOG_LEVEL: "silent",
  };
  for (const [key, value] of Object.entries(defaults))
    process.env[key] ??= value;

  for (const key of [
    "APP_URL",
    "BETTER_AUTH_URL",
    "DATABASE_URL",
    "AUTH_DATABASE_URL",
    "DATABASE_MIGRATOR_URL",
    "REDIS_URL",
    "S3_ENDPOINT",
  ]) {
    const hostname = new URL(process.env[key] ?? "").hostname;
    if (!["127.0.0.1", "localhost", "[::1]"].includes(hostname)) {
      throw new Error(`The live test fixture requires a loopback ${key}.`);
    }
  }

  const identity = createAuthDatabase();
  const migrator = postgres(
    process.env.DATABASE_MIGRATOR_URL ?? defaults.DATABASE_MIGRATOR_URL,
  );
  const users = new Set<string>();
  const organizations = new Set<string>();
  const tenants = new Set<string>();

  async function signUp() {
    const response = await handleAuth(
      liveRequest("/api/auth/sign-up/email", {
        name: "API fixture",
        email: `${randomUUID()}@example.test`,
        password: randomBytes(24).toString("hex"),
      }),
    );
    if (!response.ok)
      throw new Error(`Fixture signup failed with HTTP ${response.status}.`);
    const cookie = response.headers
      .getSetCookie()
      .map((value) => value.split(";")[0])
      .join("; ");
    const bearer = response.headers.get("set-auth-token");
    const headers = new Headers({ cookie });
    const session = await requireSession(headers);
    users.add(session.userId);
    tenants.add(session.tenantId);
    return { ...session, headers, bearer };
  }

  async function cleanup() {
    try {
      await identity.withIdentity(async (tx) => {
        for (const id of organizations)
          await tx
            .delete(authSchema.organization)
            .where(eq(authSchema.organization.id, id));
        for (const id of users)
          await tx.delete(authSchema.user).where(eq(authSchema.user.id, id));
      });
      for (const id of tenants)
        await migrator.begin(async (tx) => {
          await tx`SELECT set_config('app.current_tenant_id', ${id}, true)`;
          await tx`DELETE FROM public.usage_ledger WHERE tenant_id = ${id}`;
          await tx`DELETE FROM public.tenants WHERE id = ${id}`;
        });
    } finally {
      await Promise.all([identity.close(), migrator.end()]);
    }
  }

  return { signUp, cleanup, identity, organizations, tenants };
}

export function liveRequest(
  path: string,
  body?: unknown,
  headers?: HeadersInit,
  method = body === undefined ? "GET" : "POST",
): Request {
  const origin = process.env.BETTER_AUTH_URL ?? "http://127.0.0.1:3000";
  const requestHeaders = new Headers(headers);
  requestHeaders.set("origin", origin);
  if (body !== undefined)
    requestHeaders.set("content-type", "application/json");
  return new Request(new URL(path, origin), {
    method,
    headers: requestHeaders,
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}
