import { once } from "node:events";
import { connect } from "node:net";
import { AppError } from "@repo/shared/errors";

const chunkBytes = 64 * 1024;
const maxReplyBytes = 4096;
export type ScanUpload = (bytes: Buffer) => Promise<void>;

export function clamavScanner({
  host,
  port,
  timeoutMs = 120_000,
}: {
  host: string;
  port: number;
  timeoutMs?: number;
}): ScanUpload {
  return async (bytes) => {
    const signal = AbortSignal.timeout(timeoutMs);
    const socket = connect({ host, port, signal });
    try {
      await once(socket, "connect", { signal });
      async function send() {
        socket.write("zINSTREAM\0");
        for (let i = 0; i < bytes.length; i += chunkBytes) {
          const chunk = bytes.subarray(i, i + chunkBytes);
          const length = Buffer.alloc(4);
          length.writeUInt32BE(chunk.length);
          socket.write(length);
          if (!socket.write(chunk)) await once(socket, "drain", { signal });
        }
        socket.write(Buffer.alloc(4));
      }
      async function receive() {
        let reply = Buffer.alloc(0);
        for await (const data of socket) {
          if (
            !Buffer.isBuffer(data) ||
            reply.length + data.length > maxReplyBytes
          )
            break;
          reply = Buffer.concat([reply, data]);
          if (reply.includes(0))
            return reply.toString("utf8").split("\0", 1)[0];
        }
        return undefined;
      }
      const [result] = await Promise.all([receive(), send()]);
      if (result === "stream: OK") return;
      if (result && /^stream: .+ FOUND$/u.test(result)) {
        throw new AppError(
          "MALWARE_DETECTED",
          "Malware detected in upload.",
          422,
        );
      }
      throw new AppError(
        "PROVIDER_UNAVAILABLE",
        "Malware scanner did not verify the upload.",
        503,
      );
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(
        "PROVIDER_UNAVAILABLE",
        "Malware scanner is unavailable.",
        503,
      );
    } finally {
      socket.destroy();
    }
  };
}
