import { sourcesRepo, withTenant } from "@repo/db";
import { sourceObjectKey } from "@repo/shared/ingestion";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { POST as createNotebook } from "../app/api/notebooks/route.js";
import { POST as presign } from "../app/api/notebooks/[id]/sources/presign/route.js";
import { configureLiveWeb, liveEnabled, liveRequest } from "./live-fixtures.js";

describe.skipIf(!liveEnabled)("presigned source route", () => {
  let fixture: ReturnType<typeof configureLiveWeb>;
  beforeAll(() => {
    fixture = configureLiveWeb();
  });
  afterAll(() => fixture.cleanup());

  test("allocates a tenant-scoped pending upload and validates size, extension, and notebook access", async () => {
    const owner = await fixture.signUp();
    const other = await fixture.signUp();
    const create = await createNotebook(
      liveRequest("/api/notebooks", { title: "Files" }, owner.headers),
    );
    const {
      notebook: { id },
    } = (await create.json()) as { notebook: { id: string } };
    const context = { params: Promise.resolve({ id }) };
    const path = `/api/notebooks/${id}/sources/presign`;
    const file = { filename: "sample.pdf", byteSize: 4, type: "pdf" };

    expect(
      (await presign(liveRequest(path, file, other.headers), context)).status,
    ).toBe(404);
    expect(
      (
        await presign(
          liveRequest(
            path,
            { ...file, byteSize: 50 * 1024 * 1024 + 1 },
            owner.headers,
          ),
          context,
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await presign(
          liveRequest(path, { ...file, filename: "sample.exe" }, owner.headers),
          context,
        )
      ).status,
    ).toBe(400);
    const response = await presign(
      liveRequest(path, file, owner.headers),
      context,
    );
    expect(response.status).toBe(201);
    const result = (await response.json()) as {
      sourceId: string;
      uploadUrl: string;
    };
    const key = sourceObjectKey("quarantine", {
      tenantId: owner.tenantId,
      notebookId: id,
      sourceId: result.sourceId,
    });
    expect(new URL(result.uploadUrl).pathname).toContain(`/${key}`);
    await expect(
      withTenant(owner.tenantId, (tx) =>
        sourcesRepo.findById(tx, id, result.sourceId),
      ),
    ).resolves.toMatchObject({
      storageKey: key,
      status: "pending_upload",
      byteSize: 4,
      sourceOrdinal: 1,
    });
  });
});
