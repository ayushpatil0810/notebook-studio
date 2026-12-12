import { randomUUID } from "node:crypto";
import { notebookEventChannel } from "@web/server/notebook-events.js";
import { redisClient } from "@web/server/redis.js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { GET as events } from "../app/api/notebooks/[id]/events/route.js";
import { POST as createNotebook } from "../app/api/notebooks/route.js";
import { configureLiveWeb, liveEnabled, liveRequest } from "./live-fixtures.js";

describe.skipIf(!liveEnabled)("notebook SSE", () => {
  let fixture: ReturnType<typeof configureLiveWeb>;
  beforeAll(() => {
    fixture = configureLiveWeb();
  });
  afterAll(() => fixture.cleanup());

  test("relays validated notebook events only to an authorized session and closes on abort", async () => {
    const owner = await fixture.signUp();
    const other = await fixture.signUp();
    const created = await createNotebook(
      liveRequest("/api/notebooks", { title: "Event fixture" }, owner.headers),
    );
    const {
      notebook: { id },
    } = (await created.json()) as { notebook: { id: string } };
    const path = `/api/notebooks/${id}/events`;
    const context = { params: Promise.resolve({ id }) };
    expect(
      (await events(liveRequest(path, undefined, other.headers), context))
        .status,
    ).toBe(404);

    const controller = new AbortController();
    const stream = await events(
      new Request(liveRequest(path, undefined, owner.headers), {
        signal: controller.signal,
      }),
      context,
    );
    expect(stream.headers.get("content-type")).toContain("text/event-stream");
    const reader = stream.body?.getReader();
    if (!reader) throw new Error("Expected an SSE stream.");
    const decoder = new TextDecoder();
    try {
      expect(decoder.decode((await reader.read()).value)).toBe(
        ": connected\n\n",
      );
      const channel = notebookEventChannel(id);
      const event = {
        type: "source.updated",
        sourceId: randomUUID(),
        status: "queued",
      };
      await redisClient().publish(channel, "invalid event");
      await redisClient().publish(
        channel,
        JSON.stringify({ ...event, internalField: "redact" }),
      );
      expect(decoder.decode((await reader.read()).value)).toBe(
        `event: source.updated\ndata: ${JSON.stringify(event)}\n\n`,
      );
      controller.abort();
      await expect(reader.read()).resolves.toMatchObject({ done: true });
    } finally {
      controller.abort();
      reader.releaseLock();
    }
  });
});
