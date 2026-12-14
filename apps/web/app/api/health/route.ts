import { withTenant } from "@repo/db";
import { redisClient } from "@web/server/redis";

export const dynamic = "force-dynamic";

export async function GET() {
  try {
    await Promise.all([
      withTenant("00000000-0000-4000-8000-000000000000", async () => true),
      redisClient().ping(),
    ]);
    return Response.json(
      { status: "ready" },
      { headers: { "Cache-Control": "no-store" } },
    );
  } catch {
    return Response.json(
      { status: "unavailable" },
      {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      },
    );
  }
}
