import type { CitationRecord } from "./types.js";

export interface DisplayCitation {
  displayNumber: number;
  chunkCode: string;
  record: CitationRecord;
}

export function extractDisplayCitations(
  markdown: string,
  lookup: Readonly<Record<string, CitationRecord>>,
): { normalizedMarkdown: string; ordered: DisplayCitation[] } {
  const numbers = new Map<string, number>();
  const ordered: DisplayCitation[] = [];

  const normalizedMarkdown = markdown.replace(
    /\[(S\d+-C\d+)\]/g,
    (_match: string, chunkCode: string) => {
      const record = Object.hasOwn(lookup, chunkCode)
        ? lookup[chunkCode]
        : undefined;
      if (!record) return "";

      let displayNumber = numbers.get(chunkCode);
      if (displayNumber === undefined) {
        displayNumber = ordered.length + 1;
        numbers.set(chunkCode, displayNumber);
        ordered.push({ displayNumber, chunkCode, record });
      }

      return `[${displayNumber}](#cite-${encodeURIComponent(chunkCode)})`;
    },
  );

  return { normalizedMarkdown, ordered };
}
