import { randomUUID } from "node:crypto";
import { authSchema } from "@repo/db/auth";
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { handleAuth, requireSession } from "../src/server/auth.js";
import { configureLiveWeb, liveEnabled, liveRequest } from "./live-fixtures.js";

test("requests without credentials are rejected before database access", async () => {
  await expect(requireSession(new Headers())).rejects.toMatchObject({
    statusCode: 401,
  });
});

describe.skipIf(!liveEnabled)("Better Auth sessions", () => {
  let fixture: ReturnType<typeof configureLiveWeb>;
  beforeAll(() => {
    fixture = configureLiveWeb();
  });
  afterAll(() => fixture.cleanup());

  test("resolves distinct personal tenants from verified cookie and bearer credentials", async () => {
    const first = await fixture.signUp();
    const second = await fixture.signUp();
    expect(first.tenantId).not.toBe(second.tenantId);
    expect(first.bearer).toBeTruthy();
    await expect(
      requireSession(
        new Headers({
          authorization: `Bearer ${first.bearer}`,
          "x-tenant-id": second.tenantId,
        }),
      ),
    ).resolves.toEqual({ userId: first.userId, tenantId: first.tenantId });
  });

  test("resolves an active organization and rejects a revoked membership", async () => {
    const user = await fixture.signUp();
    const response = await handleAuth(
      liveRequest(
        "/api/auth/organization/create",
        {
          name: "Fixture team",
          slug: `fixture-${randomUUID()}`,
        },
        user.headers,
      ),
    );
    expect(response.ok).toBe(true);
    const body = (await response.json()) as { id: string };
    fixture.organizations.add(body.id);
    const active = await requireSession(user.headers);
    fixture.tenants.add(active.tenantId);
    expect(active.tenantId).not.toBe(user.tenantId);

    await fixture.identity.withIdentity(async (tx) => {
      await tx
        .delete(authSchema.member)
        .where(
          and(
            eq(authSchema.member.organizationId, body.id),
            eq(authSchema.member.userId, user.userId),
          ),
        );
    });
    await expect(requireSession(user.headers)).rejects.toMatchObject({
      statusCode: 403,
    });
  });
});
