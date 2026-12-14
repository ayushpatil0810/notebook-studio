import type {
  ArtifactStatus,
  ArtifactType,
  CitationRecord,
  SourceStatus,
  SourceType,
} from "@repo/shared/types";

export interface Notebook {
  id: string;
  title: string;
  description: string | null;
  totalTokens: number;
  createdAt: string;
  updatedAt: string;
}

export interface WorkspaceSource {
  id: string;
  type: SourceType;
  title: string;
  status: SourceStatus;
  sourceOrdinal: number;
  pageCount: number | null;
  durationSeconds: number | null;
  tokenCount: number;
  errorCode: string | null;
  originalUrl?: string | null;
  suggestedQuestions?: string[] | null;
}

export interface WorkspaceArtifact {
  id: string;
  type: ArtifactType;
  title: string;
  status: ArtifactStatus;
  payload: unknown;
  errorMessage: string | null;
  audioDurationSeconds: number | null;
}

export interface NotebookDetail {
  notebook: Notebook;
  sources: WorkspaceSource[];
  artifacts: WorkspaceArtifact[];
  tokenThreshold?: number;
}

export type Inspector =
  | { mode: "list" }
  | {
      mode: "viewer";
      sourceId: string;
      citation?: CitationRecord;
      visit: number;
    };
