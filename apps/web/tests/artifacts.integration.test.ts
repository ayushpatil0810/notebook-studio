import { PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import {
  artifactsRepo,
  messagesRepo,
  notebooksRepo,
  sourcesRepo,
  withTenant,
} from "@repo/db";
import { artifactAudioKey } from "@repo/shared/studio-job";
import { dispatchKey, ingestionQueue, studioQueue } from "@web/server/dispatch";
import { webEnv } from "@web/server/env";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { POST as createArtifact } from "../app/api/notebooks/[id]/artifacts/route";
import {
  DELETE,
  PATCH,
} from "../app/api/notebooks/[id]/artifacts/[artifactId]/route";
import { GET as readAudio } from "../app/api/notebooks/[id]/artifacts/[artifactId]/audio-url/route";
import { POST as promote } from "../app/api/notebooks/[id]/artifacts/[artifactId]/promote/route";
import { configureLiveWeb, liveEnabled, liveRequest } from "./live-fixtures";

describe.skipIf(!liveEnabled)("studio note promotion", () => {
  let fixture: ReturnType<typeof configureLiveWeb>;
  beforeAll(() => {
    fixture = configureLiveWeb();
  });
  afterAll(() => fixture.cleanup());

  it("queues selected sources and signs only ready workspace audio with Range support", async () => {
    const owner = await fixture.signUp();
    const outsider = await fixture.signUp();
    const { notebook, source } = await withTenant(
      owner.tenantId,
      async (tx) => {
        const notebook = await notebooksRepo.create(tx, {
          userId: owner.userId,
          title: "Audio fixture",
        });
        const source = await sourcesRepo.create(tx, notebook.id, {
          type: "markdown",
          title: "Report",
        });
        await sourcesRepo.update(tx, notebook.id, source.id, {
          status: "ready",
        });
        return { notebook, source };
      },
    );
    const path = `/api/notebooks/${notebook.id}/artifacts`;
    const context = { params: Promise.resolve({ id: notebook.id }) };
    const input = {
      type: "audio_overview",
      activeSourceIds: [source.id],
      options: { length: "short" },
    };
    expect(
      (
        await createArtifact(
          liveRequest(
            path,
            { ...input, activeSourceIds: [crypto.randomUUID()] },
            owner.headers,
          ),
          context,
        )
      ).status,
    ).toBe(404);
    const response = await createArtifact(
      liveRequest(path, input, owner.headers),
      context,
    );
    expect(response.status).toBe(202);
    const {
      artifact: { id: artifactId },
    } = z
      .object({
        artifact: z.object({
          id: z.uuid(),
          status: z.literal("queued"),
          payload: z.null(),
        }),
      })
      .parse(await response.json());
    const audioPath = `${path}/${artifactId}/audio-url`;
    const artifactContext = {
      params: Promise.resolve({ id: notebook.id, artifactId }),
    };
    const key = dispatchKey("generate-artifact", artifactId);
    const env = webEnv();
    const client = new S3Client({
      region: env.S3_REGION,
      ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT } : {}),
      forcePathStyle: env.S3_FORCE_PATH_STYLE,
      credentials: {
        accessKeyId: env.S3_ACCESS_KEY_ID,
        secretAccessKey: env.S3_SECRET_ACCESS_KEY,
      },
      requestChecksumCalculation: "WHEN_REQUIRED",
    });
    try {
      expect((await studioQueue().getJob(key))?.data).toEqual({
        tenantId: owner.tenantId,
        notebookId: notebook.id,
        artifactId,
        options: { length: "short" },
      });
      expect(
        (
          await readAudio(
            liveRequest(audioPath, undefined, owner.headers),
            artifactContext,
          )
        ).status,
      ).toBe(404);
      const audioKey = artifactAudioKey({
        tenantId: owner.tenantId,
        notebookId: notebook.id,
        artifactId,
      });
      await client.send(
        new PutObjectCommand({
          Bucket: env.S3_BUCKET,
          Key: audioKey,
          Body: Buffer.from("fixture audio"),
          ContentType: "audio/mpeg",
        }),
      );
      await withTenant(owner.tenantId, (tx) =>
        artifactsRepo.update(tx, notebook.id, artifactId, {
          status: "ready",
          audioKey,
          audioDurationSeconds: 1,
        }),
      );
      expect(
        (
          await readAudio(
            liveRequest(audioPath, undefined, outsider.headers),
            artifactContext,
          )
        ).status,
      ).toBe(404);
      const signed = await readAudio(
        liveRequest(audioPath, undefined, owner.headers),
        artifactContext,
      );
      const { url } = z
        .object({ url: z.url(), expiresAt: z.iso.datetime() })
        .parse(await signed.json());
      expect(new URL(url).searchParams.get("X-Amz-Expires")).toBe("900");
      const range = await fetch(url, { headers: { Range: "bytes=0-6" } });
      expect(range.status).toBe(206);
      expect(await range.text()).toBe("fixture");
      expect(
        (
          await DELETE(
            liveRequest(
              `${path}/${artifactId}`,
              undefined,
              owner.headers,
              "DELETE",
            ),
            artifactContext,
          )
        ).status,
      ).toBe(204);
      expect((await fetch(url)).status).toBe(404);
    } finally {
      client.destroy();
      await (await studioQueue().getJob(key))?.remove();
    }
  });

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
