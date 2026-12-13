import { describe, expect, it } from "vitest";
import { MAX_UPLOAD_BYTES, verifyUploadType } from "./magic-bytes.js";

function zip(names: string[]) {
  const local: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const name of names) {
    const filename = Buffer.from(name);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(filename.length, 26);
    local.push(header, filename);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50);
    entry.writeUInt16LE(filename.length, 28);
    entry.writeUInt32LE(offset, 42);
    central.push(entry, filename);
    offset += header.length + filename.length;
  }
  const directory = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(names.length, 8);
  end.writeUInt16LE(names.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...local, directory, end]);
}

describe("upload type verification", () => {
  it("identifies a PDF header and valid Markdown UTF-8", async () => {
    await expect(
      verifyUploadType(Buffer.from("%PDF-1.7\n"), "pdf"),
    ).resolves.toBe("application/pdf");
    await expect(
      verifyUploadType(Buffer.from("# Café\n"), "markdown"),
    ).resolves.toBe("text/markdown");
  });

  it("requires exact PDF header bytes", async () => {
    const bytes = Buffer.from("%PDF-1.7\n");
    bytes[0] = 0xa5;
    await expect(verifyUploadType(bytes, "pdf")).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
  });

  it("requires a Word archive rather than treating any ZIP as DOCX", async () => {
    await expect(
      verifyUploadType(
        zip(["[Content_Types].xml", "word/document.xml"]),
        "docx",
      ),
    ).resolves.toContain("wordprocessingml");
    await expect(
      verifyUploadType(zip(["notes.txt"]), "docx"),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("accepts audio signatures and rejects formats disguised as audio or text", async () => {
    const wav = Buffer.concat([
      Buffer.from("RIFF\0\0\0\0WAVE"),
      Buffer.alloc(64),
    ]);
    await expect(verifyUploadType(wav, "audio")).resolves.toBe("audio/wav");
    await expect(
      verifyUploadType(Buffer.from("# Markdown"), "audio"),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    await expect(verifyUploadType(wav, "markdown")).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
    });
    await expect(
      verifyUploadType(Buffer.from([0xff, 0xfe]), "markdown"),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
  });

  it("enforces the size limit before inspecting content", async () => {
    await expect(
      verifyUploadType(Buffer.alloc(MAX_UPLOAD_BYTES.pdf + 1), "pdf"),
    ).rejects.toMatchObject({
      code: "VALIDATION_ERROR",
      message: "Invalid upload size.",
    });
  });
});
