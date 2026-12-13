import type { BoundingBox, ExtractedSegment } from "@repo/shared/types";
import { getEncoding } from "js-tiktoken";

const minTokens = 500;
const maxTokens = 800;
const overlapTokens = 80;
const tableMax = 1_000;
const encoder = getEncoding("cl100k_base");

export function countTokens(text: string) {
  return encoder.encode(text, [], []).length;
}

export function tokenPrefix(text: string, max: number) {
  return text.slice(0, tokenBoundary(text, max));
}

function tokenBoundary(text: string, max: number, suffix = false) {
  const slice = (size: number) =>
    text.slice(suffix ? text.length - size : 0, suffix ? text.length : size);
  let low = 0;
  let high = Math.min(text.length, Math.max(max * 4, 1));
  while (high < text.length && countTokens(slice(high)) <= max) {
    low = high;
    high = Math.min(high * 2, text.length);
  }
  while (low < high) {
    const mid = Math.ceil((low + high) / 2);
    if (countTokens(slice(mid)) <= max) low = mid;
    else high = mid - 1;
  }
  const boundary = suffix ? text.length - low : low;
  const code = text.charCodeAt(boundary);
  return code >= 0xdc00 && code <= 0xdfff
    ? boundary + (suffix ? 1 : -1)
    : boundary;
}

type Segment = ExtractedSegment & { quarantined?: boolean };
type Chunk = ExtractedSegment & {
  quarantined: boolean;
  tokenCount: number;
  embeddingText: string;
};

function enclosingBox(segments: readonly Segment[]): BoundingBox | null {
  const boxes = segments.flatMap(({ bbox }) => (bbox ? [bbox] : []));
  if (boxes.length === 0) return null;
  if (boxes.length === 1) return boxes[0] ?? null;
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return {
    x,
    y,
    w: Math.max(...boxes.map((box) => box.x + box.w)) - x,
    h: Math.max(...boxes.map((box) => box.y + box.h)) - y,
  };
}

const markdownTable = /^\s*\|[^\n]*\n\s*\|\s*:?-{2,}/u;

function sectionChunks(markdown: string, segments: readonly Segment[]) {
  const first = segments[0];
  const last = segments.at(-1);
  if (!first || !last) return [];
  const chunks: Chunk[] = [];
  let start = first.startChar;
  let segmentIndex = 0;
  while (start < last.endChar) {
    while ((segments[segmentIndex]?.endChar ?? last.endChar) <= start)
      segmentIndex++;
    const current = segments[segmentIndex];
    if (!current) break;
    let end = current.endChar;
    let endIndex = segmentIndex;
    const firstText = markdown.slice(start, end);
    const preservedTable =
      start === current.startChar &&
      markdownTable.test(firstText) &&
      countTokens(firstText) <= tableMax;
    if (!preservedTable && countTokens(firstText) > maxTokens) {
      const allowed = tokenBoundary(firstText, maxTokens);
      const whitespace = firstText.lastIndexOf(" ", allowed - 1) + 1;
      end = start + (whitespace > allowed / 2 ? whitespace : allowed);
    } else if (!preservedTable) {
      while (countTokens(markdown.slice(start, end)) < minTokens) {
        const next = segments[endIndex + 1];
        if (
          !next ||
          markdownTable.test(next.text) ||
          countTokens(markdown.slice(start, next.endChar)) > maxTokens
        )
          break;
        end = next.endChar;
        endIndex++;
      }
    }
    const text = markdown.slice(start, end);
    const included = segments.slice(segmentIndex, endIndex + 1);
    const quarantined = Boolean(first.quarantined);
    chunks.push({
      text,
      startChar: start,
      endChar: end,
      headingPath: first.headingPath,
      pageNumber: first.pageNumber,
      timestampStart: current.timestampStart,
      timestampEnd: included.at(-1)?.timestampEnd ?? null,
      bbox: enclosingBox(included),
      quarantined,
      tokenCount: countTokens(text),
      embeddingText: first.headingPath
        ? `${first.headingPath}\n\n${text}`
        : text,
    });
    if (end >= last.endChar) break;
    const following = segments[endIndex + 1];
    if (
      end < (segments[endIndex]?.endChar ?? end) ||
      (!quarantined &&
        !preservedTable &&
        following &&
        !markdownTable.test(following.text) &&
        countTokens(text) >= minTokens)
    ) {
      const suffix = tokenBoundary(text, overlapTokens, true);
      start = suffix > 0 ? start + suffix : end;
    } else {
      start = following?.startChar ?? end;
    }
  }
  return chunks;
}

export function chunkDocument(markdown: string, segments: readonly Segment[]) {
  const chunks: Chunk[] = [];
  let start = 0;
  for (let index = 1; index <= segments.length; index++) {
    const prev = segments[index - 1];
    const next = segments[index];
    if (
      !next ||
      prev?.headingPath !== next.headingPath ||
      prev.pageNumber !== next.pageNumber ||
      Boolean(prev.quarantined) !== Boolean(next.quarantined)
    ) {
      chunks.push(...sectionChunks(markdown, segments.slice(start, index)));
      start = index;
    }
  }
  return chunks;
}
