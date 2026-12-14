import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";
import type { Env } from "@repo/shared/env";
import { AppError } from "@repo/shared/errors";
import type { BoundingBox } from "@repo/shared/types";
import mammoth from "mammoth";
import { z } from "zod";
import {
  assembleDocument,
  htmlToMarkdown,
  markdownPassages,
  type Passage,
} from "./document.js";

const maxPages = 500;
const wordMime =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document";
const pdfMime = "application/pdf";
const layout = z.object({
  status: z.literal("success").optional(),
  document: z.object({
    md_content: z.string(),
    json_content: z.object({
      pages: z
        .record(
          z.string(),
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
  job: z.object({
    status: z.enum(["PENDING", "RUNNING", "COMPLETED", "FAILED", "CANCELLED"]),
  }),
});
const positive = z.number().finite().positive();
const pageNumberSchema = z.number().int().positive();
const rectangle = z.object({
  x: z.number().finite(),
  y: z.number().finite(),
  w: z.number().finite().nonnegative(),
  h: z.number().finite().nonnegative(),
});
const llamaResult = z.object({
  markdown: z.object({
    pages: z.array(
      z.object({
        page_number: pageNumberSchema,
        success: z.literal(true),
        markdown: z.string(),
      }),
    ),
  }),
  items: z
    .object({
      pages: z.array(
        z.object({
          page_number: pageNumberSchema,
          success: z.literal(true),
          page_width: positive,
          page_height: positive,
          items: z.array(
            z.object({ md: z.string(), bbox: z.array(rectangle).nullish() }),
          ),
        }),
      ),
    })
    .optional(),
});
const llamaBase = "https://api.cloud.llamaindex.ai/api/v2/parse";

function normalizeBox(
  rect: BoundingBox,
  width: number,
  height: number,
): BoundingBox {
  const clamp = (value: number) => Math.max(0, Math.min(1, value));
  const x = clamp(rect.x / width);
  const y = clamp(rect.y / height);
  return {
    x,
    y,
    w: clamp((rect.x + rect.w) / width) - x,
    h: clamp((rect.y + rect.h) / height) - y,
  };
}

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
  const pageBreak = `<!-- docling-page-${randomUUID()} -->`;
  data.set("md_page_break_placeholder", pageBreak);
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
  const pageNumbers = Object.keys(pages)
    .map(Number)
    .sort((a, b) => a - b);
  let pageNumber = pageNumbers[0] ?? 1;
  const passages = document.md_content
    .split(pageBreak)
    .flatMap((page, pageIndex) => {
      pageNumber = Math.max(pageNumber, pageNumbers[pageIndex] ?? pageNumber);
      return markdownPassages(page).map((passage): Passage => {
        const index = document.json_content.texts.findIndex(
          ({ text }, index) =>
            index >= lastMatched &&
            text.trim().length > 0 &&
            passage.text.includes(text.trim()),
        );
        const prov =
          index >= 0 ? document.json_content.texts[index]?.prov[0] : undefined;
        if (index >= 0) lastMatched = index + 1;
        if (prov?.page_no !== undefined) pageNumber = prov.page_no;
        const size = pages[String(pageNumber)]?.size;
        if (!prov || !size) return { ...passage, pageNumber };
        const { l, t, r, b, coord_origin } = prov.bbox;
        return {
          ...passage,
          pageNumber,
          bbox: normalizeBox(
            {
              x: Math.min(l, r),
              y:
                coord_origin === "BOTTOMLEFT"
                  ? size.height - Math.max(t, b)
                  : Math.min(t, b),
              w: Math.abs(r - l),
              h: Math.abs(b - t),
            },
            size.width,
            size.height,
          ),
        };
      });
    });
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
  data.set(
    "configuration",
    JSON.stringify({
      tier: "agentic",
      version: "latest",
      page_ranges: { max_pages: maxPages + 1 },
      output_options: {
        markdown: { tables: { output_tables_as_markdown: true } },
      },
    }),
  );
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
  const job = `${llamaBase}/${id}?expand=markdown,items`;
  let raw: unknown;
  for (;;) {
    raw = await providerJson(request, job, { headers, signal });
    const {
      job: { status },
    } = llamaStatus.parse(raw);
    if (status === "COMPLETED") break;
    if (status === "FAILED" || status === "CANCELLED") {
      throw new AppError(
        "PROVIDER_UNAVAILABLE",
        "The document parsing service could not process this file.",
        503,
      );
    }
    await setTimeout(2_000, undefined, { signal });
  }
  const {
    markdown: { pages },
    items,
  } = llamaResult.parse(raw);
  checkPages(Math.max(pages.length, ...pages.map((page) => page.page_number)));
  const itemsByPage = new Map(
    items?.pages.map((page) => [page.page_number, page]),
  );
  return assembleDocument(
    title,
    pages.flatMap((page) => {
      const layout = itemsByPage.get(page.page_number);
      return markdownPassages(page.markdown).map((passage) => {
        const rect = layout?.items.find(
          ({ md }) => md.trim() && passage.text.includes(md.trim()),
        )?.bbox?.[0];
        return {
          ...passage,
          pageNumber: page.page_number,
          bbox:
            rect && layout
              ? normalizeBox(rect, layout.page_width, layout.page_height)
              : null,
        };
      });
    }),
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
        const { value } = await mammoth.convertToHtml(
          { buffer: file.bytes },
          { externalFileAccess: false },
        );
        const markdown = htmlToMarkdown(value);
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
