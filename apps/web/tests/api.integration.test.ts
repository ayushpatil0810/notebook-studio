import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { handleApi } from "@web/server/api.js";
import { applyRateLimit } from "@web/server/rate-limit.js";
import { configureLiveWeb, liveEnabled, liveRequest } from "./live-fixtures.js";

describe.skipIf(!liveEnabled)("API request guards", () => {
  let fixture: ReturnType<typeof configureLiveWeb>;
  beforeAll(() => {
    fixture = configureLiveWeb();
  });
  afterAll(() => fixture.cleanup());

  test("returns a correlated auth error and rate-limit headers", async () => {
    const result = await handleApi(
      liveRequest("/api/fixture"),
      "fixture",
      async () => Response.json({}),
    );
    expect(result.status).toBe(401);
    expect(result.headers.get("x-ratelimit-remaining")).toBe("0");
    await expect(result.json()).resolves.toMatchObject({
      error: {
        code: "UNAUTHORIZED",
        requestId: result.headers.get("x-request-id"),
      },
    });
  });

  test("atomically enforces the sliding window across concurrent requests", async () => {
    const key = `fixture:${randomUUID()}`;
    const results = await Promise.all(
      Array.from({ length: 3 }, () => applyRateLimit(key, randomUUID(), 2)),
    );
    expect(results.filter(({ allowed }) => allowed)).toHaveLength(2);
    expect(results.find(({ allowed }) => !allowed)).toMatchObject({
      remaining: 0,
    });
  });
});
