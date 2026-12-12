import { withTenant } from "@repo/db";
import { AppError } from "@repo/shared/errors";
import { z } from "zod";
import { requireSession, type AuthSession } from "./auth.js";
import { requireNotebook } from "./notebooks.js";
import { createRedis } from "./redis.js";

const encoder = new TextEncoder();
const HEARTBEAT_MS = 20_000;
const MAX_PENDING_FRAMES = 32;
const eventSchema = z.discriminatedUnion("type", [
  z.object({
    type: z.literal("source.updated"),
    sourceId: z.uuid(),
    status: z.enum([
      "pending_upload",
      "queued",
      "scanning",
      "parsing",
      "indexing",
      "ready",
      "failed",
    ]),
  }),
  z.object({
    type: z.literal("artifact.updated"),
    artifactId: z.uuid(),
    status: z.enum([
      "queued",
      "generating",
      "verifying",
      "synthesizing",
      "ready",
      "failed",
    ]),
  }),
]);

export function notebookEventChannel(notebookId: string) {
  return `notebook:${notebookId}:events`;
}

function parseEvent(message: string) {
  if (message.length > 4_096) return undefined;
  try {
    const result = eventSchema.safeParse(JSON.parse(message));
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

export async function notebookEventStream(
  request: Request,
  id: string,
  session: AuthSession,
) {
  const subscriber = createRedis();
  const channel = notebookEventChannel(id);
  try {
    await subscriber.subscribe(channel);
  } catch {
    subscriber.disconnect();
    throw new AppError(
      "PROVIDER_UNAVAILABLE",
      "Notebook events are temporarily unavailable.",
      503,
    );
  }

  let cancel = () => subscriber.disconnect();
  return new ReadableStream<Uint8Array>({
    start(controller) {
      let closed = false;
      let pending = 0;
      let chain = Promise.resolve();
      const heartbeat = setInterval(
        () => send(": heartbeat\n\n"),
        HEARTBEAT_MS,
      );

      function close(closeStream = true) {
        if (closed) return;
        closed = true;
        clearInterval(heartbeat);
        request.signal.removeEventListener("abort", onAbort);
        subscriber.off("message", onMessage);
        subscriber.off("end", onAbort);
        subscriber.disconnect();
        if (closeStream) controller.close();
      }

      function onAbort() {
        close();
      }

      function send(frame: string) {
        if (closed) return;
        if (
          pending >= MAX_PENDING_FRAMES ||
          (controller.desiredSize ?? 0) < -MAX_PENDING_FRAMES
        ) {
          close();
          return;
        }
        pending++;
        chain = chain
          .then(async () => {
            if (closed) return;
            const current = await requireSession(request.headers);
            if (
              current.userId !== session.userId ||
              current.tenantId !== session.tenantId
            ) {
              close();
              return;
            }
            await withTenant(session.tenantId, (tx) => requireNotebook(tx, id));
            if (!closed) controller.enqueue(encoder.encode(frame));
          })
          .catch(() => close())
          .finally(() => {
            pending--;
          });
      }

      function onMessage(receivedChannel: string, message: string) {
        if (receivedChannel !== channel) return;
        const event = parseEvent(message);
        if (event)
          send(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      }

      cancel = () => close(false);
      if (request.signal.aborted) {
        close();
        return;
      }
      request.signal.addEventListener("abort", onAbort, { once: true });
      subscriber.on("message", onMessage);
      subscriber.on("end", onAbort);
      controller.enqueue(encoder.encode(": connected\n\n"));
    },
    cancel() {
      cancel();
    },
  });
}
