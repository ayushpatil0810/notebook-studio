import { setTimeout } from "node:timers/promises";
import type { Env } from "@repo/shared/env";
import { AppError } from "@repo/shared/errors";
import mammoth from "mammoth";
import TurndownService from "turndown";
import { z } from "zod";
import {
  assembleDocument,
  markdownPassages,
  type Passage,
} from "./document.js";

const maxPages = 500;
const wordMime =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const pdfMime = "application/pdf";
const layout = z.object({
  document: z.object({
    md_content: z.string(),
    json_content: z.object({
      pages: z
        .record(
          z.object({
            size: z.object({
              width: z.number().positive(),
              height: z.number().positive(),
            }),
          }),
        )
        .optional(),
      texts: z
        .array(
          z.object({
            text: z.string(),
            prov: z
              .array(
                z.object({
                  page_no: z.number().int().positive(),
                  bbox: z.object({
                    l: z.number(),
                    t: z.number(),
                    r: z.number(),
                    b: z.number(),
                    coord_origin: z.enum(["TOPLEFT", "BOTTOMLEFT"]),
                  }),
                }),
              )
              .default([]),
          }),
        )
        .default([]),
    }),
  }),
});
const llamaId = z.object({ id: z.string().regex(/^[\w-]+$/u) });
const llamaStatus = z.object({
  status: z.enum([
    "PENDING",
    "QUEUED",
    "RUNNING",
    "SUCCESS",
    "ERROR",
    "CANCELLED",
  ]),
});
const llamaResult = z.object({
  pages: z.array(
    z.object({ page: z.number().int().positive(), md: z.string() }),
  ),
});
const llamaBase = "https://api.cloud.llamaindex.ai/api/parsing";

function checkPages(count: number) {
  if (count < 1 || count > maxPages)
    throw new AppError(
      "VALIDATION_ERROR",
      "Document exceeds the page limit or has no pages.",
      422,
    );
}

async function providerJson(
  request: typeof fetch,
  url: string | URL,
  options: RequestInit,
) {
  try {
    const response = await request(url, { ...options, redirect: "error" });
    if (!response.ok) throw new Error("Parsing service request failed");
    return (await response.json()) as unknown;
  } catch {
    throw new AppError(
      "PROVIDER_UNAVAILABLE",
      "The document parsing service is unavailable.",
      503,
    );
  }
}

async function parseDocling(
  { bytes, kind, title }: DocumentFile,
  endpoint: string,
  request: typeof fetch,
) {
  const data = new FormData();
  data.set(
    "files",
    new Blob([Uint8Array.from(bytes)], {
      type: kind === "pdf" ? pdfMime : wordMime,
    }),
    `source.${kind}`,
  );
  data.append("to_formats", "md");
  data.append("to_formats", "json");
  data.set("max_num_pages", String(maxPages));
  const { document } = layout.parse(
    await providerJson(request, new URL("/v1/convert/file", endpoint), {
      method: "POST",
      body: data,
      signal: AbortSignal.timeout(180_000),
    }),
  );
  const pages = document.json_content.pages ?? {};
  const count = Object.keys(pages).length;
  if (kind === "pdf" || count) checkPages(count);
  if (kind === "docx")
    return assembleDocument(
      title,
      markdownPassages(document.md_content),
      count || null,
    );

  let lastMatched = 0;
  let pageNumber = 1;
  const passages = markdownPassages(document.md_content).map(
    (passage): Passage => {
      const index = document.json_content.texts.findIndex(
        ({ text }, index) =>
          index >= lastMatched &&
          text.trim().length > 0 &&
          passage.text.includes(text.trim()),
      );
      const prov =
        index >= 0 ? document.json_content.texts[index]?.prov[0] : undefined;
      if (index >= 0) lastMatched = index + 1;
      if (prov) pageNumber = prov.page_no;
      const size = pages[String(pageNumber)]?.size;
      if (!prov || !size) return { ...passage, pageNumber };
      const { l, t, r, b, coord_origin } = prov.bbox;
      const clamp = (value: number) => Math.max(0, Math.min(1, value));
      const x = clamp(Math.min(l, r) / size.width);
      const y = clamp(
        (coord_origin === "BOTTOMLEFT"
          ? size.height - Math.max(t, b)
          : Math.min(t, b)) / size.height,
      );
      const right = clamp(Math.max(l, r) / size.width);
      const bottom = clamp(
        (coord_origin === "BOTTOMLEFT"
          ? size.height - Math.min(t, b)
          : Math.max(t, b)) / size.height,
      );
      return {
        ...passage,
        pageNumber,
        bbox: { x, y, w: right - x, h: bottom - y },
      };
    },
  );
  return assembleDocument(title, passages, count);
}

async function parseLlama(
  { bytes, kind, title }: DocumentFile,
  key: string,
  request: typeof fetch,
) {
  const data = new FormData();
  data.set(
    "file",
    new Blob([Uint8Array.from(bytes)], {
      type: kind === "pdf" ? pdfMime : wordMime,
    }),
    `source.${kind}`,
  );
  data.set("max_pages", String(maxPages));
  const headers = { authorization: `Bearer ${key}` };
  const signal = AbortSignal.timeout(180_000);
  const { id } = llamaId.parse(
    await providerJson(request, `${llamaBase}/upload`, {
      method: "POST",
      headers,
      body: data,
      signal,
    }),
  );
  const job = `${llamaBase}/job/${id}`;
  for (;;) {
    const { status } = llamaStatus.parse(
      await providerJson(request, job, { headers, signal }),
    );
    if (status === "SUCCESS") break;
    if (status === "ERROR" || status === "CANCELLED") {
      throw new AppError(
        "PROVIDER_UNAVAILABLE",
        "The document parsing service could not process this file.",
        503,
      );
    }
    await setTimeout(2_000, undefined, { signal });
  }
  const { pages } = llamaResult.parse(
    await providerJson(request, `${job}/result/json`, { headers, signal }),
  );
  checkPages(pages.length);
  return assembleDocument(
    title,
    pages.flatMap((page) =>
      markdownPassages(page.md).map((passage) => ({
        ...passage,
        pageNumber: page.page,
      })),
    ),
    pages.length,
  );
}

interface DocumentFile {
  bytes: Buffer;
  kind: "pdf" | "docx";
  title: string;
}
type ParserEnv = Pick<Env, "DOCLING_URL" | "LLAMAPARSE_API_KEY" | "NODE_ENV">;

export function createDocumentParser(
  env: ParserEnv,
  request: typeof fetch = fetch,
) {
  return async (file: DocumentFile) => {
    if (env.DOCLING_URL || env.LLAMAPARSE_API_KEY) {
      try {
        return env.DOCLING_URL
          ? await parseDocling(file, env.DOCLING_URL, request)
          : await parseLlama(file, env.LLAMAPARSE_API_KEY ?? "", request);
      } catch (error) {
        if (error instanceof AppError) throw error;
        throw new AppError(
          "PROVIDER_UNAVAILABLE",
          "The document parser returned an invalid result.",
          503,
        );
      }
    }
    if (env.NODE_ENV === "production") {
      throw new AppError(
        "PROVIDER_UNAVAILABLE",
        "No document parsing service is configured.",
        503,
      );
    }
    if (file.kind === "docx") {
      try {
        const { value } = await mammoth.convertToHtml({ buffer: file.bytes });
        const markdown = new TurndownService({ headingStyle: "atx" }).turndown(
          value,
        );
        return assembleDocument(file.title, markdownPassages(markdown));
      } catch {
        throw new AppError(
          "VALIDATION_ERROR",
          "Word document could not be parsed.",
          422,
        );
      }
    }
    const { PDFParse } = await import("pdf-parse");
    const parser = new PDFParse({
      data: Uint8Array.from(file.bytes),
      isEvalSupported: false,
      disableFontFace: true,
    });
    try {
      const info = await parser.getInfo();
      checkPages(info.total);
      const extracted = await parser.getText();
      return assembleDocument(
        file.title,
        extracted.pages.flatMap((page) =>
          markdownPassages(page.text).map((passage) => ({
            ...passage,
            pageNumber: page.num,
          })),
        ),
        info.total,
      );
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError("VALIDATION_ERROR", "PDF could not be parsed.", 422);
    } finally {
      await parser.destroy();
    }
  };
}
