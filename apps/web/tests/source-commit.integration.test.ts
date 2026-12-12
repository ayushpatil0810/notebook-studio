import { sourcesRepo, withTenant } from "@repo/db";
import { dispatchKey, ingestionQueue } from "@web/server/dispatch.js";
import { objectStorage } from "@web/server/storage.js";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { POST as commit } from "../app/api/notebooks/[id]/sources/[sourceId]/commit/route.js";
import { configureLiveWeb, liveEnabled, liveRequest } from "./live-fixtures.js";
import { createUpload } from "./upload-fixtures.js";

describe.skipIf(!liveEnabled)("source commit route", () => {
  let fixture: ReturnType<typeof configureLiveWeb>;
  beforeAll(() => {
    fixture = configureLiveWeb();
  });
  afterAll(() => fixture.cleanup());

  test("queues only a completed in-tenant upload and reuses the job on concurrent retries", async () => {
    const owner = await fixture.signUp();
    const other = await fixture.signUp();
    const upload = await createUpload(owner.headers, owner.tenantId);
    const { ref, context } = upload;
    const key = dispatchKey("ingest-source", ref.sourceId);
    const endpoint = `${upload.path}/commit`;
    try {
      expect(
        (await commit(liveRequest(endpoint, {}, owner.headers), context))
          .status,
      ).toBe(409);
      expect(
        (await commit(liveRequest(endpoint, {}, other.headers), context))
          .status,
      ).toBe(404);
      expect(
        (await fetch(upload.uploadUrl, { method: "PUT", body: "test" })).ok,
      ).toBe(true);
      const results = await Promise.all(
        Array.from({ length: 2 }, () =>
          commit(liveRequest(endpoint, {}, owner.headers), context),
        ),
      );
      expect(results.map((result) => result.status)).toEqual([202, 202]);
      const expected = await objectStorage().inspectQuarantine(ref);
      expect(await ingestionQueue().getJob(key)).toMatchObject({
        id: key,
        name: "ingest-source",
        data: { ...ref, uploadETag: expected?.etag },
      });
      await expect(
        withTenant(owner.tenantId, (tx) =>
          sourcesRepo.findById(tx, ref.notebookId, ref.sourceId),
        ),
      ).resolves.toMatchObject({ status: "queued" });
    } finally {
      await Promise.all([
        objectStorage().deleteObject("quarantine", ref),
        (await ingestionQueue().getJob(key))?.remove(),
      ]);
    }
  });
});
