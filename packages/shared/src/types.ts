export type SourceType =
  "pdf" | "docx" | "url" | "youtube" | "audio" | "markdown" | "note";

export type SourceStatus =
  | "pending_upload"
  | "queued"
  | "scanning"
  | "parsing"
  | "indexing"
  | "ready"
  | "failed";

export type ArtifactType =
  "note" | "study_guide" | "timeline" | "faq" | "mind_map" | "audio_overview";
export type ArtifactStatus =
  "queued" | "generating" | "verifying" | "synthesizing" | "ready" | "failed";
export type MessageRole = "user" | "assistant";

/** A page rectangle in normalized coordinates, with the origin at its top left. */
export interface BoundingBox {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface CitationRecord {
  chunkCode: string;
  sourceId: string;
  sourceTitle: string;
  chunkId: string;
  pageNumber: number | null;
  startChar: number | null;
  endChar: number | null;
  timestampStart: number | null;
  bbox: BoundingBox | null;
  excerpt: string;
}

export interface ExtractedSegment {
  text: string;
  headingPath: string | null;
  pageNumber: number | null;
  startChar: number;
  endChar: number;
  timestampStart: number | null;
  timestampEnd: number | null;
  bbox: BoundingBox | null;
}

export interface ExtractedDocument {
  title: string;
  markdown: string;
  pageCount: number | null;
  durationSeconds: number | null;
  segments: ExtractedSegment[];
}
