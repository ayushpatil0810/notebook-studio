import { messagesRepo, notebooksRepo, sourcesRepo, withTenant } from "@repo/db";
import { dispatchKey, ingestionQueue } from "@web/server/dispatch";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { POST as createArtifact } from "../app/api/notebooks/[id]/artifacts/route";
import { PATCH } from "../app/api/notebooks/[id]/artifacts/[artifactId]/route";
import { POST as promote } from "../app/api/notebooks/[id]/artifacts/[artifactId]/promote/route";
import { configureLiveWeb, liveEnabled, liveRequest } from "./live-fixtures";

describe.skipIf(!liveEnabled)("studio note promotion", () => {
  let fixture: ReturnType<typeof configureLiveWeb>;
  beforeAll(() => {
    fixture = configureLiveWeb();
  });
  afterAll(() => fixture.cleanup());

  it("pins an assistant message and promotes an immutable note snapshot once", async () => {
    const owner = await fixture.signUp();
    const outsider = await fixture.signUp();
    const { notebook, message } = await withTenant(
      owner.tenantId,
      async (tx) => {
        const notebook = await notebooksRepo.create(tx, {
          userId: owner.userId,
          title: "Studio fixture",
        });
        const message = await messagesRepo.append(tx, notebook.id, {
          userId: owner.userId,
          role: "assistant",
          content: "The original study results.",
          activeSourceIds: [],
        });
        return { notebook, message };
      },
    );
    const path = `/api/notebooks/${notebook.id}/artifacts`;
    const notebookContext = { params: Promise.resolve({ id: notebook.id }) };
    const create = await createArtifact(
      liveRequest(
        path,
        {
          type: "note",
          title: "Pinned result",
          sourceMessageId: message.id,
        },
        owner.headers,
      ),
      notebookContext,
    );
    expect(create.status).toBe(201);
    const { artifact } = z
      .object({
        artifact: z.object({
          id: z.uuid(),
          status: z.literal("ready"),
          payload: z.object({
            markdown: z.string(),
            sourceMessageId: z.uuid(),
          }),
        }),
      })
      .parse(await create.json());
    expect(artifact.payload).toMatchObject({
      markdown: message.content,
      sourceMessageId: message.id,
    });
    const artifactContext = {
      params: Promise.resolve({ id: notebook.id, artifactId: artifact.id }),
    };
    const promotePath = `${path}/${artifact.id}/promote`;
    expect(
      (
        await promote(
          liveRequest(promotePath, {}, outsider.headers),
          artifactContext,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await promote(liveRequest(promotePath, {}, owner.headers), {
          params: Promise.resolve({
            id: crypto.randomUUID(),
            artifactId: artifact.id,
          }),
        })
      ).status,
    ).toBe(404);
    const results = await Promise.all([
      promote(liveRequest(promotePath, {}, owner.headers), artifactContext),
      promote(liveRequest(promotePath, {}, owner.headers), artifactContext),
    ]);
    expect(results.map(({ status }) => status)).toEqual([202, 202]);
    const queued = z.object({
      sourceId: z.uuid(),
      status: z.literal("queued"),
    });
    const [first, second] = await Promise.all(
      results.map(async (response) => queued.parse(await response.json())),
    );
    expect(first).toEqual(second);
    if (!first) throw new Error("Missing first promoted source.");
    const key = dispatchKey("ingest-source", first.sourceId);
    try {
      const edit = await PATCH(
        liveRequest(
          `${path}/${artifact.id}`,
          {
            payload: { markdown: "A later edit." },
          },
          owner.headers,
          "PATCH",
        ),
        artifactContext,
      );
      expect(edit.status).toBe(200);
      expect((await ingestionQueue().getJob(key))?.data).toEqual({
        tenantId: owner.tenantId,
        notebookId: notebook.id,
        sourceId: first.sourceId,
      });
      const promoted = await withTenant(owner.tenantId, (tx) =>
        sourcesRepo.list(tx, notebook.id),
      );
      expect(promoted).toHaveLength(1);
      expect(promoted[0]).toMatchObject({
        id: first.sourceId,
        type: "note",
        title: "Pinned result",
        originArtifactId: artifact.id,
        extractedMarkdown: message.content,
        status: "queued",
        storageKey: null,
      });
    } finally {
      await (await ingestionQueue().getJob(key))?.remove();
    }
  });
});
