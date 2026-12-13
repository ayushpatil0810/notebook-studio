import type { BoundingBox, ExtractedDocument } from "@repo/shared/types";
import TurndownService from "turndown";
import { tables } from "turndown-plugin-gfm";

export function htmlToMarkdown(html: string) {
  return new TurndownService({ headingStyle: "atx" })
    .use(tables)
    .turndown(html);
}

export interface Passage {
  text: string;
  pageNumber?: number | null | undefined;
  timestampStart?: number | null | undefined;
  timestampEnd?: number | null | undefined;
  bbox?: BoundingBox | null | undefined;
}

export function markdownPassages(markdown: string): Passage[] {
  const passages: Passage[] = [];
  let block: string[] = [];
  let fence: string | undefined;
  function flush() {
    const text = block.join("\n").trim();
    if (text) passages.push({ text });
    block = [];
  }
  for (const line of markdown.replace(/\r\n?/gu, "\n").split("\n")) {
    const marker = /^ {0,3}(`{3,}|~{3,})/u.exec(line)?.[1];
    if (fence) {
      block.push(line);
      if (marker?.startsWith(fence)) {
        fence = undefined;
        flush();
      }
    } else if (marker) {
      flush();
      fence = marker;
      block.push(line);
    } else if (/^ {0,3}#{1,6}\s/u.test(line)) {
      flush();
      passages.push({ text: line.trim() });
    } else if (line.trim() === "") {
      flush();
    } else {
      block.push(line);
    }
  }
  flush();
  return passages;
}

export function assembleDocument<T extends Passage>(
  title: string,
  passages: readonly T[],
  pageCount: number | null = null,
  durationSeconds: number | null = null,
) {
  const headings: string[] = [];
  let markdown = "";
  const segments = passages.map((passage, index) => {
    const heading = /^ {0,3}(#{1,6})[ \t]+([^\n]+)/u.exec(passage.text);
    if (heading?.[1] && heading[2]) {
      const level = heading[1].length;
      headings.length = level - 1;
      headings[level - 1] = heading[2].replace(/\s+#+\s*$/u, "").trim();
    }
    if (index > 0) markdown += "\n\n";
    const startChar = markdown.length;
    markdown += passage.text;
    return {
      ...passage,
      headingPath: headings.filter(Boolean).join(" / ") || null,
      pageNumber: passage.pageNumber ?? null,
      bbox: passage.bbox ?? null,
      timestampStart: passage.timestampStart ?? null,
      timestampEnd: passage.timestampEnd ?? null,
      startChar,
      endChar: markdown.length,
    };
  });
  return {
    title,
    pageCount,
    durationSeconds,
    markdown,
    segments,
  } satisfies ExtractedDocument;
}
