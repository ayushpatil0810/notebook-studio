import { describe, expect, it, vi } from "vitest";
import { createDocumentParser } from "./document-parsers.js";
import { htmlToMarkdown, markdownPassages } from "./document.js";

const file = {
  bytes: Buffer.from("%PDF-1.4\n"),
  kind: "pdf" as const,
  title: "Document",
};

describe("hosted document layout", () => {
  it("normalizes Docling rectangles and keeps unmatched tables on their page", async () => {
    const request = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe("https://docling.example/v1/convert/file");
      const form = init?.body;
      if (!(form instanceof FormData)) throw new Error("Missing form");
      const pageBreak = form.get("md_page_break_placeholder");
      const size = { width: 100, height: 200 };
      return Response.json({
        status: "success",
        document: {
          md_content: `# Timetable\n\n${String(pageBreak)}\n\n| Time |\n| --- |\n| 8:00 |`,
          json_content: {
            pages: { 1: { size }, 2: { size } },
            texts: [
              {
                text: "Timetable",
                prov: [
                  {
                    page_no: 1,
                    bbox: {
                      l: 10,
                      r: 50,
                      t: 180,
                      b: 160,
                      coord_origin: "BOTTOMLEFT",
                    },
                  },
                ],
              },
            ],
          },
        },
      });
    });
    const parse = createDocumentParser(
      {
        NODE_ENV: "production",
        DOCLING_URL: "https://docling.example",
        LLAMAPARSE_API_KEY: undefined,
      },
      request,
    );
    const result = await parse(file);
    expect(result.pageCount).toBe(2);
    expect(result.segments.map(({ pageNumber }) => pageNumber)).toEqual([1, 2]);
    expect(result.segments[0]?.bbox).toMatchObject({
      x: 0.1,
      y: 0.1,
      w: 0.4,
      h: 0.1,
    });
    expect(result.segments[1]?.text).toContain("| 8:00 |");
  });

  it("uses LlamaParse v2 multipart upload and joins result geometry by page", async () => {
    const request = vi.fn<typeof fetch>(async (url, init) => {
      if (init?.method === "POST") {
        expect(String(url)).toBe(
          "https://api.cloud.llamaindex.ai/api/v2/parse/upload",
        );
        return Response.json({ id: "fixture-id", status: "PENDING" });
      }
      expect(String(url)).toContain(
        "/api/v2/parse/fixture-id?expand=markdown,items",
      );
      const page = { page_number: 1, success: true };
      return Response.json({
        job: { status: "COMPLETED" },
        markdown: { pages: [{ ...page, markdown: "Example text" }] },
        items: {
          pages: [
            {
              ...page,
              page_width: 100,
              page_height: 100,
              items: [
                { md: "Example text", bbox: [{ x: 25, y: 25, w: 25, h: 25 }] },
              ],
            },
          ],
        },
      });
    });
    const parse = createDocumentParser(
      {
        NODE_ENV: "production",
        DOCLING_URL: undefined,
        LLAMAPARSE_API_KEY: "fixture-key",
      },
      request,
    );
    const result = await parse(file);
    expect(result.segments[0]).toMatchObject({
      pageNumber: 1,
      text: "Example text",
      bbox: { x: 0.25, y: 0.25, w: 0.25, h: 0.25 },
    });
  });
});

it("converts HTML headings and table rows into preserved Markdown passages", () => {
  const html =
    "<h2>Timetable</h2><table><thead><tr><th>Time</th><th>Station</th></tr></thead>" +
    "<tbody><tr><td>08:00</td><td>Central</td></tr></tbody></table>";
  const markdown = htmlToMarkdown(html);
  expect(markdownPassages(markdown).map(({ text }) => text)).toEqual([
    "## Timetable",
    "| Time | Station |\n| --- | --- |\n| 08:00 | Central |",
  ]);
});
