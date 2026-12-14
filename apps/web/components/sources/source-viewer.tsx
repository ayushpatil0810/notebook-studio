"use client";

import type { CitationRecord } from "@repo/shared/types";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowLeft,
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { api, messageFor, notebookUrl } from "@web/workspace/api";
import type { WorkspaceSource } from "@web/workspace/types";
import { timestamp } from "../chat/citation-badge";
import { SafeMarkdown } from "../chat/safe-markdown";
import { PdfHighlightViewer } from "./pdf-highlight-viewer";

export interface SourceChunk extends CitationRecord {
  content: string;
  headingPath: string | null;
  timestampEnd: number | null;
}
export interface ChunkPage {
  page: number;
  hasNext: boolean;
  chunks: SourceChunk[];
}

export function chunkUrl(
  id: string,
  sourceId: string,
  page = 1,
  code?: string,
) {
  const params = new URLSearchParams({ page: String(page) });
  if (code !== undefined) params.set("code", code);
  return `${notebookUrl(id)}/sources/${sourceId}/chunks?${params}`;
}

function youtubeId(value: string | null | undefined) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    if (url.protocol !== "https:") return undefined;
    let id: string | undefined;
    if (url.hostname === "youtu.be") id = url.pathname.split("/")[1];
    if (
      ["youtube.com", "www.youtube.com", "m.youtube.com"].includes(url.hostname)
    ) {
      id =
        url.searchParams.get("v") ??
        url.pathname.match(/^\/(?:shorts|embed|live)\/([^/]+)/u)?.[1];
    }
    return id && /^[\w-]{11}$/u.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
}

export function SourceViewer({
  id,
  source,
  citation,
  onClose,
}: {
  id: string;
  source: WorkspaceSource;
  citation?: CitationRecord;
  onClose(): void;
}) {
  const [page, setPage] = useState(1);
  const [code, setCode] = useState(citation?.chunkCode);
  const [seek, setSeek] = useState(citation?.timestampStart ?? 0);
  const [time, setTime] = useState(seek);
  const audio = useRef<HTMLAudioElement>(null);
  const highlighted = useRef<HTMLElement>(null);
  const file = useQuery({
    queryKey: ["source-file", id, source.id],
    queryFn: () =>
      api<{ url: string }>(`${notebookUrl(id)}/sources/${source.id}/file-url`),
    enabled: ["pdf", "audio"].includes(source.type),
    staleTime: 240_000,
  });
  const isMedia = source.type === "audio" || source.type === "youtube";
  const passages = useQuery({
    queryKey: ["source-chunks", id, source.id, page, code],
    queryFn: () => api<ChunkPage>(chunkUrl(id, source.id, page, code)),
    enabled: source.type !== "pdf",
  });
  const video =
    source.type === "youtube" ? youtubeId(source.originalUrl) : undefined;
  useEffect(() => {
    if (passages.data && code)
      highlighted.current?.scrollIntoView({
        block: "nearest",
        behavior: "smooth",
      });
  }, [code, passages.data]);

  function go(next: number) {
    setCode(undefined);
    setPage(next);
  }
  function jump(chunk: SourceChunk) {
    if (chunk.timestampStart === null) return;
    setSeek(chunk.timestampStart);
    setTime(chunk.timestampStart);
    if (audio.current && audio.current.readyState > 0)
      audio.current.currentTime = chunk.timestampStart;
  }

  return (
    <>
      <header className="pane-heading viewer-heading">
        <button
          className="button quiet icon-button"
          type="button"
          aria-label="Back to source list"
          onClick={onClose}
        >
          <ArrowLeft size={18} />
        </button>
        <div>
          <h2 title={source.title}>{source.title}</h2>
          <span className="source-kind">{source.type}</span>
        </div>
        {file.data && (
          <a
            className="button quiet icon-button"
            href={file.data.url}
            aria-label="Download source"
          >
            <Download size={17} />
          </a>
        )}
      </header>
      <div className="pane-scroll viewer-content">
        {file.isPending && file.fetchStatus === "fetching" && (
          <p role="status" className="muted">
            Opening source…
          </p>
        )}
        {file.error && (
          <div className="stack">
            <p role="alert" className="inline-error">
              {messageFor(file.error)}
            </p>
            <button className="button" onClick={() => void file.refetch()}>
              Retry file
            </button>
          </div>
        )}
        {source.type === "pdf" && file.data && (
          <PdfHighlightViewer
            url={file.data.url}
            {...(citation ? { citation } : {})}
          />
        )}
        {source.type === "audio" && file.data && (
          <audio
            ref={audio}
            src={file.data.url}
            controls
            preload="metadata"
            onLoadedMetadata={(event) => {
              event.currentTarget.currentTime = seek;
            }}
            onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
          />
        )}
        {video && (
          <div className="video-embed">
            <iframe
              title={`${source.title} player`}
              src={`https://www.youtube-nocookie.com/embed/${video}?start=${Math.floor(seek)}`}
              allow="encrypted-media; picture-in-picture; fullscreen"
              referrerPolicy="strict-origin-when-cross-origin"
            />
            <a
              href={`https://www.youtube.com/watch?v=${video}&t=${Math.floor(seek)}s`}
              target="_blank"
              rel="noopener noreferrer nofollow"
            >
              Watch on YouTube <ExternalLink size={13} />
            </a>
          </div>
        )}
        {source.type !== "pdf" && passages.isPending && (
          <p className="muted" role="status">
            Loading passages…
          </p>
        )}
        {passages.error && (
          <div className="stack">
            <p role="alert" className="inline-error">
              {messageFor(passages.error)}
            </p>
            <button className="button" onClick={() => go(1)}>
              View all passages
            </button>
          </div>
        )}
        {passages.data && (
          <>
            <h3 className="passage-heading">
              {isMedia ? "Transcript" : "Source passages"}
            </h3>
            {passages.data.chunks.length === 0 && (
              <p className="muted">No indexed passages on this page.</p>
            )}
            <div className="passage-list">
              {passages.data.chunks.map((chunk) => {
                const cited = chunk.chunkCode === code;
                const playing =
                  isMedia &&
                  chunk.timestampStart !== null &&
                  time >= chunk.timestampStart &&
                  (chunk.timestampEnd === null
                    ? time === chunk.timestampStart
                    : time < chunk.timestampEnd);
                return (
                  <article
                    key={chunk.chunkId}
                    className="source-passage"
                    data-chunk-code={chunk.chunkCode}
                    data-cited={cited}
                    data-playing={playing}
                    ref={cited ? highlighted : undefined}
                  >
                    {isMedia && chunk.timestampStart !== null && (
                      <button
                        type="button"
                        className="button quiet transcript-time"
                        onClick={() => jump(chunk)}
                      >
                        {timestamp(chunk.timestampStart)}
                      </button>
                    )}
                    <SafeMarkdown markdown={chunk.content} />
                  </article>
                );
              })}
            </div>
            <nav
              className="viewer-pagination"
              aria-label="Source passage pages"
            >
              <button
                type="button"
                className="button quiet icon-button"
                aria-label="Previous passage page"
                disabled={passages.data.page <= 1}
                onClick={() => go((passages.data?.page ?? 1) - 1)}
              >
                <ChevronLeft size={17} />
              </button>
              <span>Passages · {passages.data.page}</span>
              <button
                type="button"
                className="button quiet icon-button"
                aria-label="Next passage page"
                disabled={!passages.data.hasNext}
                onClick={() => go((passages.data?.page ?? 1) + 1)}
              >
                <ChevronRight size={17} />
              </button>
            </nav>
          </>
        )}
      </div>
    </>
  );
}
