import { AppError } from "@repo/shared/errors";
import { fileTypeFromBuffer } from "file-type";
import yauzl from "yauzl";

export type UploadKind = "pdf" | "docx" | "audio" | "markdown";
export const MAX_UPLOAD_BYTES = {
  pdf: 50 * 1024 ** 2,
  docx: 50 * 1024 ** 2,
  audio: 200 * 1024 ** 2,
  markdown: 50 * 1024 ** 2,
} satisfies Record<UploadKind, number>;

const audioMime = new Map([
  ["mp3", "audio/mpeg"],
  ["wav", "audio/wav"],
  ["m4a", "audio/mp4"],
  ["ogg", "audio/ogg"],
  ["opus", "audio/ogg"],
  ["oga", "audio/ogg"],
]);
const docxMime =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const utf8 = new TextDecoder("utf-8", { fatal: true });
// Markdown may contain spacing controls, but binary controls identify non-text data.
// eslint-disable-next-line no-control-regex
const binaryControls = /[\u0000-\u0008\u000E-\u001F\u007F]/u;

function invalidFormat() {
  return new AppError(
    "VALIDATION_ERROR",
    "Uploaded contents do not match a supported file type.",
    422,
  );
}

function hasWordArchive(bytes: Buffer): Promise<boolean> {
  return new Promise((resolve) => {
    yauzl.fromBuffer(
      bytes,
      { lazyEntries: true, strictFileNames: true },
      (error, zip) => {
        if (error || !zip) {
          resolve(false);
          return;
        }
        const files = new Set<string>();
        let expandedBytes = 0;
        const invalid = () => {
          zip.close();
          resolve(false);
        };
        zip.on("error", invalid);
        zip.on("entry", (entry: yauzl.Entry) => {
          expandedBytes += entry.uncompressedSize;
          if (
            zip.entryCount > 5_000 ||
            expandedBytes > 200 * 1024 ** 2 ||
            entry.isEncrypted() ||
            files.has(entry.fileName)
          ) {
            invalid();
            return;
          }
          files.add(entry.fileName);
          zip.readEntry();
        });
        zip.on("end", () => {
          zip.close();
          resolve(
            files.has("[Content_Types].xml") && files.has("word/document.xml"),
          );
        });
        zip.readEntry();
      },
    );
  });
}

export async function verifyUploadType(bytes: Buffer, kind: UploadKind) {
  if (bytes.length === 0 || bytes.length > MAX_UPLOAD_BYTES[kind]) {
    throw new AppError("VALIDATION_ERROR", "Invalid upload size.", 422);
  }

  if (kind === "pdf") {
    if (
      /^%PDF-[12]\.\d[\r\n]/u.test(bytes.subarray(0, 10).toString("latin1"))
    ) {
      return "application/pdf";
    }
    throw invalidFormat();
  }

  if (kind === "docx") {
    if (
      bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 3, 4])) &&
      (await hasWordArchive(bytes))
    ) {
      return docxMime;
    }
    throw invalidFormat();
  }

  const detected = await fileTypeFromBuffer(bytes).catch(() => undefined);
  if (kind === "audio") {
    const mime = detected && audioMime.get(detected.ext);
    if (mime) return mime;
    throw invalidFormat();
  }

  if (detected) throw invalidFormat();
  try {
    if (!binaryControls.test(utf8.decode(bytes))) return "text/markdown";
  } catch {
    throw invalidFormat();
  }
  throw invalidFormat();
}
