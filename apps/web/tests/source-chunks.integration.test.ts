import { chunksRepo, notebooksRepo, sourcesRepo, withTenant } from "@repo/db";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET } from "../app/api/notebooks/[id]/sources/[sourceId]/chunks/route";
import { configureLiveWeb, liveEnabled, liveRequest } from "./live-fixtures";

describe.skipIf(!liveEnabled)("source passage viewer", () => {
  let fixture: ReturnType<typeof configureLiveWeb>;
  beforeAll(() => {
    fixture = configureLiveWeb();
  });
  afterAll(() => fixture.cleanup());

  it("resolves a citation within the correct source and excludes quarantined chunks", async () => {
    const user = await fixture.signUp();
    const outsider = await fixture.signUp();
    const { notebook, source } = await withTenant(user.tenantId, async (tx) => {
      const notebook = await notebooksRepo.create(tx, {
        userId: user.userId,
        title: "Passage fixture",
      });
      const source = await sourcesRepo.create(tx, notebook.id, {
        type: "pdf",
        title: "Study report",
      });
      await chunksRepo.replace(tx, notebook.id, source.id, [
        { content: "Verified text.", tokenCount: 4, pageNumber: 1 },
        { content: "Quarantined text.", tokenCount: 4, quarantined: true },
      ]);
      await sourcesRepo.update(tx, notebook.id, source.id, { status: "ready" });
      return { notebook, source };
    });
    const base = `/api/notebooks/${notebook.id}/sources/${source.id}/chunks`;
    const context = {
      params: Promise.resolve({ id: notebook.id, sourceId: source.id }),
    };
    const valid = await GET(
      liveRequest(`${base}?code=S1-C1`, undefined, user.headers),
      context,
    );
    expect(valid.status).toBe(200);
    expect(await valid.json()).toMatchObject({
      page: 1,
      chunks: [
        {
          chunkCode: "S1-C1",
          sourceTitle: "Study report",
          content: "Verified text.",
        },
      ],
    });
    expect(
      (
        await GET(
          liveRequest(`${base}?code=S1-C2`, undefined, user.headers),
          context,
        )
      ).status,
    ).toBe(404);
    expect(
      (await GET(liveRequest(base, undefined, outsider.headers), context))
        .status,
    ).toBe(404);
  });
});
