import { once } from "node:events";
import { createServer } from "node:net";
import { describe, expect, it } from "vitest";
import { clamavScanner } from "./clamav.js";

async function runWithClamd(
  reply: string,
  assertScan: (target: { host: string; port: number }) => Promise<void>,
) {
  const requests: Buffer[] = [];
  const server = createServer((socket) => {
    socket.on("data", (data) => {
      requests.push(data);
      if (Buffer.concat(requests).length >= 22) socket.end(reply);
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    if (!address || typeof address === "string")
      throw new Error("Test server is unavailable");
    await assertScan({ host: "127.0.0.1", port: address.port });
    expect(Buffer.concat(requests)).toEqual(
      Buffer.concat([
        Buffer.from("zINSTREAM\0"),
        Buffer.from([0, 0, 0, 4]),
        Buffer.from("text"),
        Buffer.alloc(4),
      ]),
    );
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
}

describe("ClamAV INSTREAM", () => {
  it("accepts a framed clean response", async () => {
    await runWithClamd("stream: OK\0", async (target) => {
      await expect(
        clamavScanner(target)(Buffer.from("text")),
      ).resolves.toBeUndefined();
    });
  });

  it.each([
    ["stream: Test-Signature FOUND\0", "MALWARE_DETECTED"],
    ["stream: INSTREAM size limit exceeded. ERROR\0", "PROVIDER_UNAVAILABLE"],
    ["stream: OK", "PROVIDER_UNAVAILABLE"],
  ])("fails closed on %j", async (reply, code) => {
    await runWithClamd(reply, async (target) => {
      await expect(
        clamavScanner(target)(Buffer.from("text")),
      ).rejects.toMatchObject({ code });
    });
  });

  it.runIf(process.env.WORKER_INTEGRATION === "1")(
    "scans clean data and detects the standard EICAR fixture with a live daemon",
    async () => {
      const scan = clamavScanner({
        host: "127.0.0.1",
        port: 3310,
        timeoutMs: 30_000,
      });
      const eicar = Buffer.from(
        [
          "X5O!P%@AP[4",
          "\\PZX54(P^)7CC)7}",
          "$EICAR-STANDARD-",
          "ANTIVIRUS-TEST-FILE!$H+H*",
        ].join(""),
      );
      await expect(
        scan(Buffer.from("Known clean fixture.")),
      ).resolves.toBeUndefined();
      await expect(scan(eicar)).rejects.toMatchObject({
        code: "MALWARE_DETECTED",
      });
    },
  );

  it.runIf(process.env.WORKER_INTEGRATION === "1")(
    "scans supported uploads above the daemon's default stream limit",
    async () => {
      const scan = clamavScanner({ host: "127.0.0.1", port: 3310 });
      await expect(
        scan(Buffer.alloc(26 * 1024 ** 2, 0x20)),
      ).resolves.toBeUndefined();
    },
    30_000,
  );
});
