import {
  contextCaches,
  notebooks,
  notebooksRepo,
  sourcesRepo,
  withTenant,
} from "@repo/db";
import { sourceObjectKey } from "@repo/shared/ingestion";
import { objectStorage } from "@web/server/storage.js";
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { DELETE as remove } from "../app/api/notebooks/[id]/sources/[sourceId]/route.js";
import { GET as fileUrl } from "../app/api/notebooks/[id]/sources/[sourceId]/file-url/route.js";
import { configureLiveWeb, liveEnabled, liveRequest } from "./live-fixtures.js";
import { createUpload } from "./upload-fixtures.js";

describe.skipIf(!liveEnabled)("source file access and deletion", () => {
  let fixture: ReturnType<typeof configureLiveWeb>;
  beforeAll(() => {
    fixture = configureLiveWeb();
  });
  afterAll(() => fixture.cleanup());

  test("only signs verified files and removes their objects, cache and token count on delete", async () => {
    const owner = await fixture.signUp();
    const other = await fixture.signUp();
    const upload = await createUpload(owner.headers, owner.tenantId);
    const { ref, context, path } = upload;
    const key = sourceObjectKey("verified", ref);
    try {
      expect(
        (
          await fileUrl(
            liveRequest(`${path}/file-url`, undefined, owner.headers),
            context,
          )
        ).status,
      ).toBe(404);
      expect(
        (await fetch(upload.uploadUrl, { method: "PUT", body: "test" })).ok,
      ).toBe(true);
      const pending = await objectStorage().inspectQuarantine(ref);
      if (!pending) throw new Error("Expected the fixture object.");
      // Seed the state that the later verification worker will produce.
      await objectStorage().copyQuarantineToVerified(
        ref,
        pending.etag,
        "text/markdown",
      );
      await withTenant(owner.tenantId, async (tx) => {
        await sourcesRepo.update(tx, ref.notebookId, ref.sourceId, {
          status: "ready",
          storageKey: key,
          tokenCount: 3,
        });
        await tx
          .update(notebooks)
          .set({ totalTokens: 3 })
          .where(eq(notebooks.id, ref.notebookId));
        await tx.insert(contextCaches).values({
          tenantId: owner.tenantId,
          notebookId: ref.notebookId,
          provider: "google",
          fingerprint: "fixture",
          modelId: "fixture",
          tokenCount: 3,
          expiresAt: new Date(Date.now() + 60_000),
        });
      });
      const signed = await fileUrl(
        liveRequest(`${path}/file-url`, undefined, owner.headers),
        context,
      );
      expect(signed.status).toBe(200);
      const { url } = (await signed.json()) as { url: string };
      expect(new URL(url).pathname).toContain(`/${key}`);
      await expect((await fetch(url)).text()).resolves.toBe("test");
      expect(
        (
          await fileUrl(
            liveRequest(`${path}/file-url`, undefined, other.headers),
            context,
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await remove(
            liveRequest(path, undefined, other.headers, "DELETE"),
            context,
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await remove(
            liveRequest(path, undefined, owner.headers, "DELETE"),
            context,
          )
        ).status,
      ).toBe(204);
      expect(
        (
          await remove(
            liveRequest(path, undefined, owner.headers, "DELETE"),
            context,
          )
        ).status,
      ).toBe(204);
      expect(await objectStorage().inspectQuarantine(ref)).toBeUndefined();
      const deleted = await fetch(url);
      expect(deleted.status).toBe(404);
      await deleted.arrayBuffer();
      const state = await withTenant(owner.tenantId, async (tx) => ({
        notebook: await notebooksRepo.findById(tx, ref.notebookId),
        caches: await tx
          .select()
          .from(contextCaches)
          .where(eq(contextCaches.notebookId, ref.notebookId)),
      }));
      expect(state.notebook?.totalTokens).toBe(0);
      expect(state.caches).toEqual([]);
    } finally {
      await Promise.all([
        objectStorage().deleteObject("quarantine", ref),
        objectStorage().deleteObject("verified", ref),
      ]);
    }
  });
});
