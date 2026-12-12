import { createHash, randomUUID } from "node:crypto";
import { drizzleAdapter } from "@better-auth/drizzle-adapter";
import {
  authSchema,
  createAuthDatabase,
  type AuthTransaction,
} from "@repo/db/auth";
import { AppError } from "@repo/shared/errors";
import { betterAuth } from "better-auth/minimal";
import { bearer, organization } from "better-auth/plugins";
import { and, eq } from "drizzle-orm";
import { webEnv } from "./env.js";
import { applyRateLimit } from "./rate-limit.js";

let identity: ReturnType<typeof createAuthDatabase> | undefined;

function authFor(tx: AuthTransaction) {
  const env = webEnv();
  const google =
    env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET
      ? {
          clientId: env.GOOGLE_CLIENT_ID,
          clientSecret: env.GOOGLE_CLIENT_SECRET,
        }
      : undefined;

  return betterAuth({
    database: drizzleAdapter(tx, {
      provider: "pg",
      schema: authSchema,
      transaction: true,
    }),
    baseURL: env.BETTER_AUTH_URL,
    secret: env.BETTER_AUTH_SECRET,
    trustedOrigins: [new URL(env.APP_URL).origin],
    logger: { disabled: true },
    rateLimit: {
      enabled: env.NODE_ENV !== "test",
      customStorage: {
        async consume(key, rule) {
          const digest = createHash("sha256").update(key).digest("hex");
          const result = await applyRateLimit(
            `auth:${digest}`,
            randomUUID(),
            rule.max,
            rule.window * 1000,
          );
          return {
            allowed: result.allowed,
            retryAfter: result.allowed
              ? null
              : Math.max(1, result.resetAt - Math.floor(Date.now() / 1000)),
          };
        },
      },
    },
    emailAndPassword: { enabled: true, minPasswordLength: 12 },
    ...(google ? { socialProviders: { google } } : {}),
    advanced: { database: { generateId: "uuid" } },
    plugins: [
      bearer({ requireSignature: true }),
      organization({ requireEmailVerificationOnInvitation: true }),
    ],
  });
}

export function handleAuth(request: Request): Promise<Response> {
  identity ??= createAuthDatabase();
  return identity.withIdentity((tx) => authFor(tx).handler(request));
}

export interface AuthSession {
  userId: string;
  tenantId: string;
}

export function requireSession(headers: Headers): Promise<AuthSession> {
  if (!headers.has("cookie") && !headers.has("authorization")) {
    return Promise.reject(
      new AppError("UNAUTHORIZED", "Sign in to continue.", 401),
    );
  }

  identity ??= createAuthDatabase();
  return identity.withIdentity(async (tx) => {
    const current = await authFor(tx).api.getSession({
      headers,
      query: { disableCookieCache: true, disableRefresh: true },
    });
    if (!current)
      throw new AppError("UNAUTHORIZED", "Sign in to continue.", 401);

    const userId = current.user.id;
    const organizationId = current.session.activeOrganizationId;
    if (organizationId) {
      const [membership] = await tx
        .select({ tenantId: authSchema.organization.workspaceTenantId })
        .from(authSchema.member)
        .innerJoin(
          authSchema.organization,
          eq(authSchema.organization.id, authSchema.member.organizationId),
        )
        .where(
          and(
            eq(authSchema.member.userId, userId),
            eq(authSchema.member.organizationId, organizationId),
          ),
        );
      if (!membership)
        throw new AppError(
          "FORBIDDEN",
          "You no longer belong to this workspace.",
          403,
        );
      return { userId, tenantId: membership.tenantId };
    }

    const [personal] = await tx
      .select({ tenantId: authSchema.user.workspaceTenantId })
      .from(authSchema.user)
      .where(eq(authSchema.user.id, userId));
    if (!personal)
      throw new AppError("UNAUTHORIZED", "Sign in to continue.", 401);
    return { userId, tenantId: personal.tenantId };
  });
}
