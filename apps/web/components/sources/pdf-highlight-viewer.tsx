"use client";

import type { BoundingBox, CitationRecord } from "@repo/shared/types";
import { ChevronLeft, ChevronRight } from "lucide-react";
import type { PDFDocumentProxy, RenderTask } from "pdfjs-dist";
import type { TextItem } from "pdfjs-dist/types/src/display/api";
import { useEffect, useRef, useState } from "react";

function textItem(item: object): item is TextItem {
  return "str" in item && typeof item.str === "string";
}

function normalized(text: string) {
  return text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, "");
}

export function PdfHighlightViewer({
  url,
  citation,
}: {
  url: string;
  citation?: CitationRecord;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [width, setWidth] = useState(0);
  const [pdf, setPdf] = useState<PDFDocumentProxy>();
  const [page, setPage] = useState(citation?.pageNumber ?? 1);
  const [error, setError] = useState("");
  const [ready, setReady] = useState(false);
  const [boxes, setBoxes] = useState<BoundingBox[]>([]);

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) =>
      setWidth(Math.floor(entry?.contentRect.width ?? 0)),
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    let cancelled = false;
    let cleanup: (() => void) | undefined;
    void import("pdfjs-dist")
      .then((pdfjs) => {
        if (cancelled) return;
        pdfjs.GlobalWorkerOptions.workerSrc = "/pdf-assets/pdf.worker.min.mjs";
        const task = pdfjs.getDocument({
          url,
          cMapUrl: "/pdf-assets/cmaps/",
          cMapPacked: true,
          standardFontDataUrl: "/pdf-assets/standard_fonts/",
          wasmUrl: "/pdf-assets/wasm/",
        });
        cleanup = () => {
          void task.destroy().catch(() => undefined);
        };
        return task.promise.then((document) => {
          if (!cancelled) {
            setPdf(document);
            setPage((number) =>
              Math.min(Math.max(number, 1), document.numPages),
            );
          }
        });
      })
      .catch(() => {
        if (!cancelled) setError("This PDF could not be opened.");
      });
    return () => {
      cancelled = true;
      cleanup?.();
    };
  }, [url]);

  useEffect(() => {
    if (!pdf || !width || !canvas.current) return;
    let cancelled = false;
    let task: RenderTask | undefined;
    const element = canvas.current;
    void (async () => {
      setReady(false);
      setBoxes([]);
      const documentPage = await pdf.getPage(page);
      if (cancelled) return;
      const unscaled = documentPage.getViewport({ scale: 1 });
      const viewport = documentPage.getViewport({
        scale: width / unscaled.width,
      });
      const ratio = Math.min(window.devicePixelRatio || 1, 2);
      element.width = Math.ceil(viewport.width * ratio);
      element.height = Math.ceil(viewport.height * ratio);
      element.style.width = `${viewport.width}px`;
      element.style.height = `${viewport.height}px`;
      task = documentPage.render({
        canvas: element,
        viewport,
        transform: [ratio, 0, 0, ratio, 0, 0],
      });
      await task.promise;
      if (cancelled) return;
      setReady(true);
      if (citation?.pageNumber !== page) return;
      if (citation.bbox) {
        setBoxes([citation.bbox]);
        return;
      }
      const target = normalized(citation.excerpt.slice(0, 60));
      if (!target) return;
      const { items } = await documentPage.getTextContent();
      const text = items.filter(textItem);
      const joined = text.map(({ str }) => normalized(str)).join("");
      const full = joined.indexOf(target);
      const partial = target.slice(0, 24);
      const start =
        full >= 0 ? full : partial.length >= 8 ? joined.indexOf(partial) : -1;
      if (start < 0 || cancelled) return;
      const end = start + (full >= 0 ? target.length : partial.length);
      let offset = 0;
      const matches = text.flatMap((item) => {
        const from = offset;
        offset += normalized(item.str).length;
        if (offset <= start || from >= end || offset === from) return [];
        const [x = 0, y = 0] = viewport.convertToViewportPoint(
          item.transform[4] ?? 0,
          item.transform[5] ?? 0,
        );
        const h = item.height * viewport.scale;
        return [
          {
            x: x / viewport.width,
            y: (y - h) / viewport.height,
            w: (item.width * viewport.scale) / viewport.width,
            h: h / viewport.height,
          },
        ];
      });
      if (!cancelled) setBoxes(matches);
    })().catch(() => {
      if (!cancelled) setError("This PDF page could not be rendered.");
    });
    return () => {
      cancelled = true;
      task?.cancel();
    };
  }, [citation, page, pdf, width]);

  return (
    <div className="pdf-viewer">
      <div className="viewer-pagination">
        <button
          type="button"
          className="button quiet icon-button"
          aria-label="Previous PDF page"
          disabled={page <= 1 || !pdf}
          onClick={() => setPage(page - 1)}
        >
          <ChevronLeft size={17} />
        </button>
        <span>
          Page {page}
          {pdf ? ` of ${pdf.numPages}` : ""}
        </span>
        <button
          type="button"
          className="button quiet icon-button"
          aria-label="Next PDF page"
          disabled={!pdf || page >= pdf.numPages}
          onClick={() => setPage(page + 1)}
        >
          <ChevronRight size={17} />
        </button>
      </div>
      {error && (
        <p role="alert" className="inline-error">
          {error}
        </p>
      )}
      {!ready && !error && (
        <p role="status" className="muted">
          Rendering PDF…
        </p>
      )}
      <div ref={frame} className="pdf-frame">
        <canvas
          ref={canvas}
          role="img"
          aria-label={`PDF page ${page}`}
          hidden={!ready}
        />
        {ready &&
          boxes.map((box, index) => (
            <span
              key={index}
              className="pdf-highlight"
              data-citation-highlight="true"
              aria-label="Cited passage highlight"
              style={{
                left: `${box.x * 100}%`,
                top: `${box.y * 100}%`,
                width: `${box.w * 100}%`,
                height: `${box.h * 100}%`,
              }}
            />
          ))}
      </div>
    </div>
  );
}
