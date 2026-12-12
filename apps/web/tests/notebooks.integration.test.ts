import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { GET as list, POST as create } from "../app/api/notebooks/route.js";
import {
  DELETE as remove,
  GET as detail,
  PATCH as update,
} from "../app/api/notebooks/[id]/route.js";
import { dispatchKey, ingestionQueue } from "@web/server/dispatch.js";
import { configureLiveWeb, liveEnabled, liveRequest } from "./live-fixtures.js";

describe.skipIf(!liveEnabled)("notebook API", () => {
  let fixture: ReturnType<typeof configureLiveWeb>;
  beforeAll(() => {
    fixture = configureLiveWeb();
  });
  afterAll(() => fixture.cleanup());

  test("creates, lists, updates and deletes within the authenticated workspace", async () => {
    const owner = await fixture.signUp();
    const other = await fixture.signUp();
    const forged = new Headers(owner.headers);
    forged.set("x-tenant-id", other.tenantId);
    const created = await create(
      liveRequest("/api/notebooks", { title: "Scoped notebook" }, forged),
    );
    expect(created.status).toBe(201);
    const { notebook } = (await created.json()) as { notebook: { id: string } };
    const path = `/api/notebooks/${notebook.id}`;
    const params = { params: Promise.resolve({ id: notebook.id }) };
    const key = dispatchKey("purge-notebook", notebook.id);
    try {
      await expect(
        (
          await list(liveRequest("/api/notebooks", undefined, owner.headers))
        ).json(),
      ).resolves.toMatchObject({ notebooks: [{ id: notebook.id }] });
      await expect(
        (
          await list(liveRequest("/api/notebooks", undefined, other.headers))
        ).json(),
      ).resolves.toEqual({ notebooks: [] });
      expect(
        (await detail(liveRequest(path, undefined, other.headers), params))
          .status,
      ).toBe(404);
      expect(
        (
          await update(
            liveRequest(
              path,
              { title: "Foreign edit" },
              other.headers,
              "PATCH",
            ),
            params,
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await remove(
            liveRequest(path, undefined, other.headers, "DELETE"),
            params,
          )
        ).status,
      ).toBe(404);
      expect(
        (
          await create(
            liveRequest(
              "/api/notebooks",
              { title: "Forged", tenantId: other.tenantId },
              owner.headers,
            ),
          )
        ).status,
      ).toBe(400);
      await expect(
        (
          await update(
            liveRequest(path, { title: "Updated" }, owner.headers, "PATCH"),
            params,
          )
        ).json(),
      ).resolves.toMatchObject({ notebook: { title: "Updated" } });
      await expect(
        (
          await detail(liveRequest(path, undefined, owner.headers), params)
        ).json(),
      ).resolves.toMatchObject({
        notebook: { title: "Updated" },
        sources: [],
        artifacts: [],
      });
      expect(
        (
          await remove(
            liveRequest(path, undefined, owner.headers, "DELETE"),
            params,
          )
        ).status,
      ).toBe(204);
      expect(
        (
          await remove(
            liveRequest(path, undefined, owner.headers, "DELETE"),
            params,
          )
        ).status,
      ).toBe(204);
      expect(await ingestionQueue().getJob(key)).toMatchObject({
        id: key,
        name: "purge-notebook",
        data: { tenantId: owner.tenantId, notebookId: notebook.id },
      });
      expect(
        (await detail(liveRequest(path, undefined, owner.headers), params))
          .status,
      ).toBe(404);
    } finally {
      await (await ingestionQueue().getJob(key))?.remove();
    }
  });
});
