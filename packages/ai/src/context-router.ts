import { createHash, createHmac } from "node:crypto";
import type { CitationRecord } from "@repo/shared/types";
import { groundedChatPrompt } from "./prompts/grounded-chat.js";

export { groundedChatPromptVersion } from "./prompts/grounded-chat.js";

export const LONG_CONTEXT_TOKEN_THRESHOLD = 200_000;

export interface ContextSource {
  id: string;
  sourceOrdinal: number;
  title: string;
  contentHash: string | null;
  tokenCount: number;
}

export interface ContextChunk extends Omit<
  CitationRecord,
  "sourceTitle" | "excerpt"
> {
  content: string;
  chunkIndex: number;
  headingPath: string | null;
  tokenCount: number;
}

export interface ContextInput {
  notebookId: string;
  sources: readonly ContextSource[];
  delimiterSecret: string;
  strictGrounding: boolean;
  question: string;
}

export interface RoutedContext {
  mode: "context_cache" | "hybrid_rag";
  systemPrefix: string;
  volatileUserBlock: string;
  allowedChunkIds: Set<string>;
  citationLookup: Map<string, CitationRecord>;
  cacheFingerprint: string;
}

export function contextMode(
  sources: readonly ContextSource[],
  threshold = LONG_CONTEXT_TOKEN_THRESHOLD,
): RoutedContext["mode"] {
  const tokens = sources.reduce((sum, source) => sum + source.tokenCount, 0);
  return tokens < threshold ? "context_cache" : "hybrid_rag";
}

function xml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function chunkLocation(chunk: ContextChunk) {
  if (chunk.pageNumber !== null) return ` (Page ${chunk.pageNumber})`;
  if (chunk.timestampStart === null) return "";
  const seconds = Math.floor(chunk.timestampStart);
  return ` (${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")})`;
}

export function buildContext(
  input: ContextInput,
  chunks: readonly ContextChunk[],
  mode: RoutedContext["mode"],
  instructions: (tag: string) => string = (tag) =>
    groundedChatPrompt(tag, input.strictGrounding),
): RoutedContext {
  const cacheFingerprint = createHash("sha256")
    .update(
      `${input.notebookId}:${input.sources
        .map(({ id, contentHash }) => `${id}:${contentHash ?? ""}`)
        .sort()
        .join("|")}`,
    )
    .digest("hex");
  const tag = `src_${createHmac("sha256", input.delimiterSecret)
    .update(cacheFingerprint)
    .digest("hex")
    .slice(0, 8)}`;
  const citationLookup = new Map<string, CitationRecord>();
  const chunksBySource = new Map<string, ContextChunk[]>();
  for (const chunk of chunks) {
    const sourceChunks = chunksBySource.get(chunk.sourceId) ?? [];
    sourceChunks.push(chunk);
    chunksBySource.set(chunk.sourceId, sourceChunks);
  }

  const blocks: string[] = [];
  for (const source of [...input.sources].sort(
    (a, b) => a.sourceOrdinal - b.sourceOrdinal,
  )) {
    const sourceChunks = chunksBySource.get(source.id);
    if (!sourceChunks?.length) continue;
    const lines = [
      `<${tag} id="S${source.sourceOrdinal}" title="${xml(source.title)}">`,
    ];
    for (const chunk of sourceChunks.sort(
      (a, b) => a.chunkIndex - b.chunkIndex,
    )) {
      if (citationLookup.has(chunk.chunkCode)) continue;
      const { content } = chunk;
      citationLookup.set(chunk.chunkCode, {
        chunkCode: chunk.chunkCode,
        chunkId: chunk.chunkId,
        sourceId: source.id,
        sourceTitle: source.title,
        pageNumber: chunk.pageNumber,
        startChar: chunk.startChar,
        endChar: chunk.endChar,
        timestampStart: chunk.timestampStart,
        bbox: chunk.bbox,
        excerpt: content.slice(0, 200),
      });
      // The address is trusted metadata. Citation-looking text inside an excerpt is data.
      const text = xml(content).replace(/\[(S\d+-C\d+)\]/gu, "&#91;$1&#93;");
      lines.push(`[${chunk.chunkCode}]${chunkLocation(chunk)} ${text}`);
    }
    lines.push(`</${tag}>`);
    blocks.push(lines.join("\n"));
  }

  return {
    mode,
    systemPrefix: `${instructions(tag)}\n\n<sources>\n${blocks.join("\n")}\n</sources>`,
    volatileUserBlock: input.question,
    allowedChunkIds: new Set(citationLookup.keys()),
    citationLookup,
    cacheFingerprint,
  };
}
