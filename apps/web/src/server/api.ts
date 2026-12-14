import { randomUUID } from "node:crypto";
import { AppError } from "@repo/shared/errors";
import {
  activeTraceId,
  inSpan,
  withNotebookScope,
} from "@repo/shared/telemetry";
import type { Logger } from "pino";
import { requireSession, type AuthSession } from "./auth";
import { webEnv } from "./env";
import { appLogger } from "./logger";
import { API_LIMIT, applyRateLimit, type RateLimit } from "./rate-limit";

export interface ApiContext extends AuthSession {
  requestId: string;
  log: Logger;
}

function applyHeaders(response: Response, requestId: string, rate: RateLimit) {
  const headers = new Headers(response.headers);
  headers.set(
    "Cache-Control",
    response.headers.get("Cache-Control") ?? "no-store",
  );
  headers.set("X-Request-Id", requestId);
  headers.set("X-RateLimit-Limit", String(rate.limit));
  headers.set("X-RateLimit-Remaining", String(rate.remaining));
  headers.set("X-RateLimit-Reset", String(rate.resetAt));
  if (!rate.allowed && response.status === 429) {
    headers.set(
      "Retry-After",
      String(Math.max(1, rate.resetAt - Math.floor(Date.now() / 1000))),
    );
  }
  return new Response(response.body, { status: response.status, headers });
}

export async function handleApi(
  request: Request,
  operation: string,
  handler: (context: ApiContext) => Promise<Response>,
  ratePolicy = { key: "api", limit: API_LIMIT },
): Promise<Response> {
  return inSpan("api.authenticated", async (span) => {
    const requestId = randomUUID();
    const traceId = activeTraceId();
    span.setAttributes({
      "notebook.api.operation": operation,
      "notebook.request_id": requestId,
    });
    const startedAt = performance.now();
    let log = appLogger().child({
      requestId,
      traceId,
      operation,
      method: request.method,
    });
    let rate: RateLimit = {
      allowed: false,
      limit: ratePolicy.limit,
      remaining: 0,
      resetAt: 0,
    };
    let response: Response;

    try {
      const origin = request.headers.get("origin");
      if (
        origin &&
        request.method !== "GET" &&
        ![
          new URL(webEnv().APP_URL).origin,
          new URL(webEnv().BETTER_AUTH_URL).origin,
        ].includes(origin)
      ) {
        throw new AppError(
          "FORBIDDEN",
          "The request origin is not permitted.",
          403,
        );
      }
      const session = await requireSession(request.headers);
      log = log.child({ userId: session.userId, tenantId: session.tenantId });
      rate = await applyRateLimit(
        `${ratePolicy.key}:${session.tenantId}:${session.userId}`,
        requestId,
        ratePolicy.limit,
      );
      if (!rate.allowed)
        throw new AppError("RATE_LIMITED", "Too many requests.", 429);
      response = await withNotebookScope({ tenantId: session.tenantId }, () =>
        handler({ ...session, requestId, log }),
      );
    } catch (error) {
      const failure =
        error instanceof AppError
          ? error
          : new AppError("INTERNAL_ERROR", "An unexpected error occurred.");
      if (failure.statusCode >= 500)
        log.error({ code: failure.code }, "API request failed");
      response = Response.json(
        {
          error: {
            code: failure.code,
            message:
              failure.statusCode >= 500 &&
              failure.code !== "PROVIDER_UNAVAILABLE"
                ? "An unexpected error occurred."
                : failure.message,
            requestId,
            ...(failure.statusCode < 500 && failure.details
              ? { details: failure.details }
              : {}),
          },
        },
        { status: failure.statusCode },
      );
    }

    log.info(
      {
        statusCode: response.status,
        elapsedMs: Math.round(performance.now() - startedAt),
      },
      "API request completed",
    );
    span.setAttribute("notebook.api.status", response.status);
    return applyHeaders(response, requestId, rate);
  });
}
