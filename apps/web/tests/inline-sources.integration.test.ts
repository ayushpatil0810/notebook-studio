import { sourcesRepo, withTenant } from "@repo/db";
import { dispatchKey, ingestionQueue } from "@web/server/dispatch";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { z } from "zod";
import { POST as createNotebook } from "../app/api/notebooks/route";
import { POST as submitText } from "../app/api/notebooks/[id]/sources/text/route";
import { POST as submitUrl } from "../app/api/notebooks/[id]/sources/url/route";
import { configureLiveWeb, liveEnabled, liveRequest } from "./live-fixtures";

describe.skipIf(!liveEnabled)("non-file ingestion API", () => {
  let fixture: ReturnType<typeof configureLiveWeb>;
  beforeAll(() => {
    fixture = configureLiveWeb();
  });
  afterAll(() => fixture.cleanup());

  it("authenticates and scopes submissions, then hands off only source references", async () => {
    const owner = await fixture.signUp();
    const other = await fixture.signUp();
    const notebook = await createNotebook(
      liveRequest("/api/notebooks", { title: "Queued sources" }, owner.headers),
    );
    expect(notebook.status).toBe(201);
    const {
      notebook: { id: notebookId },
    } = z
      .object({ notebook: z.object({ id: z.uuid() }) })
      .parse(await notebook.json());
    const base = `/api/notebooks/${notebookId}/sources`;
    const context = { params: Promise.resolve({ id: notebookId }) };
    const remote = { type: "url", url: "https://example.test/article#section" };
    expect(
      (await submitUrl(liveRequest(`${base}/url`, remote), context)).status,
    ).toBe(401);
    expect(
      (
        await submitUrl(
          liveRequest(`${base}/url`, remote, other.headers),
          context,
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await submitUrl(
          liveRequest(
            `${base}/url`,
            { ...remote, url: "http://example.test" },
            owner.headers,
          ),
          context,
        )
      ).status,
    ).toBe(400);
    const sources: string[] = [];
    try {
      const markdown = "# Example\n\n" + "A source paragraph. ".repeat(2500);
      for (const [response, expected] of [
        [
          await submitUrl(
            liveRequest(`${base}/url`, remote, owner.headers),
            context,
          ),
          {
            type: "url",
            title: "example.test",
            originalUrl: "https://example.test/article",
          },
        ],
        [
          await submitText(
            liveRequest(
              `${base}/text`,
              { title: "Example", content: markdown },
              owner.headers,
            ),
            context,
          ),
          {
            type: "markdown",
            title: "Example",
            extractedMarkdown: markdown,
          },
        ],
      ] as const) {
        expect(response.status).toBe(202);
        const { sourceId } = z
          .object({ sourceId: z.uuid(), status: z.literal("queued") })
          .parse(await response.json());
        sources.push(sourceId);
        const job = await ingestionQueue().getJob(
          dispatchKey("ingest-source", sourceId),
        );
        expect(job?.data).toEqual({
          tenantId: owner.tenantId,
          notebookId,
          sourceId,
        });
        await expect(
          withTenant(owner.tenantId, (tx) =>
            sourcesRepo.findById(tx, notebookId, sourceId),
          ),
        ).resolves.toMatchObject({
          ...expected,
          status: "queued",
          storageKey: null,
        });
      }
    } finally {
      for (const sourceId of sources) {
        const job = await ingestionQueue().getJob(
          dispatchKey("ingest-source", sourceId),
        );
        await job?.remove();
      }
    }
  });
});
