import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, test } from "vitest";
import { objectStorage } from "@web/server/storage.js";
import { configureLiveWeb, liveEnabled } from "./live-fixtures.js";

describe.skipIf(!liveEnabled)("S3-compatible storage", () => {
  let fixture: ReturnType<typeof configureLiveWeb>;
  beforeAll(() => {
    fixture = configureLiveWeb();
  });
  afterAll(() => fixture.cleanup());

  test("signs the exact quarantine length and permits a conditional copy and read", async () => {
    const source = {
      tenantId: randomUUID(),
      notebookId: randomUUID(),
      sourceId: randomUUID(),
    };
    const storage = objectStorage();
    try {
      const signed = await storage.presignQuarantineUpload(source, 4);
      expect(
        new URL(signed.url).searchParams.get("X-Amz-SignedHeaders"),
      ).toContain("content-length");
      expect(new URL(signed.url).searchParams.get("X-Amz-Expires")).toBe("600");
      const mismatch = await fetch(signed.url, {
        method: "PUT",
        body: "wrong length",
      });
      expect(mismatch.status).toBe(403);
      await mismatch.arrayBuffer();
      const upload = await fetch(signed.url, { method: "PUT", body: "test" });
      expect(upload.ok).toBe(true);
      const metadata = await storage.inspectQuarantine(source);
      expect(metadata?.byteSize).toBe(4);
      if (!metadata) throw new Error("Expected uploaded test object.");

      await expect(
        storage.copyQuarantineToVerified(
          source,
          '"invalid-etag"',
          "text/plain",
        ),
      ).rejects.toThrow();
      await storage.copyQuarantineToVerified(
        source,
        metadata.etag,
        "text/plain",
      );
      const signedRead = await storage.presignReadUrl(source);
      expect(new URL(signedRead.url).searchParams.get("X-Amz-Expires")).toBe(
        "300",
      );
      const downloaded = await fetch(signedRead.url);
      expect(downloaded.headers.get("content-disposition")).toContain(
        "attachment",
      );
      await expect(downloaded.text()).resolves.toBe("test");
    } finally {
      await Promise.all([
        storage.deleteObject("quarantine", source),
        storage.deleteObject("verified", source),
      ]);
    }
  });
});
