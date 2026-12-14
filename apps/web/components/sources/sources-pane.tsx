"use client";

import {
  BookOpen,
  FileAudio,
  FileText,
  Globe,
  Library,
  Plus,
} from "lucide-react";
import { useState } from "react";
import { useStore } from "zustand";
import type { WorkspaceStore } from "@web/workspace/state";
import type { WorkspaceSource } from "@web/workspace/types";
import { AddSourceModal } from "./add-source-modal";
import { SourceViewer } from "./source-viewer";

export function SourcesPane({
  id,
  sources,
  store,
  connected,
}: {
  id: string;
  sources: WorkspaceSource[];
  store: WorkspaceStore;
  connected: boolean;
}) {
  const [adding, setAdding] = useState(false);
  const selected = useStore(store, (state) => state.activeSourceIds);
  const inspector = useStore(store, (state) => state.inspector);
  const ready = sources.filter(({ status }) => status === "ready");
  const selectedReady = ready.filter(({ id }) => selected.has(id)).length;
  const all = ready.length > 0 && selectedReady === ready.length;
  if (inspector.mode === "viewer") {
    const source = sources.find(({ id }) => id === inspector.sourceId);
    if (source)
      return (
        <SourceViewer
          key={inspector.visit}
          id={id}
          source={source}
          {...(inspector.citation ? { citation: inspector.citation } : {})}
          onClose={() => store.getState().closeInspector()}
        />
      );
  }
  return (
    <>
      <header className="pane-heading">
        <div className="pane-title">
          <Library size={18} />
          <h2>Sources</h2>
        </div>
        <span
          className="live-marker"
          title={
            connected ? "Live updates connected" : "Reconnecting live updates"
          }
          data-live={connected}
        />
      </header>
      <div className="sources-toolbar">
        <button
          type="button"
          className="button source-add"
          onClick={() => setAdding(true)}
        >
          <Plus size={17} />
          Add source
        </button>
      </div>
      <div className="pane-scroll">
        {!!sources.length && (
          <label className="check-label source-select-all">
            <input
              type="checkbox"
              checked={all}
              ref={(element) => {
                if (element) element.indeterminate = !all && selectedReady > 0;
              }}
              disabled={!ready.length}
              onChange={() =>
                store.getState().toggleAll(ready.map(({ id }) => id))
              }
            />
            Select all{" "}
            <span className="count-number">
              {selectedReady}/{ready.length}
            </span>
          </label>
        )}
        {!sources.length && (
          <div className="panel-empty">
            <BookOpen size={25} />
            <h3>No sources yet</h3>
            <p>
              Upload a document, add a link, or paste text to start your
              research.
            </p>
          </div>
        )}
        {!!sources.length && (
          <ul className="source-list">
            {sources.map((source) => {
              const Icon = ["audio", "youtube"].includes(source.type)
                ? FileAudio
                : source.type === "url"
                  ? Globe
                  : FileText;
              return (
                <li
                  key={source.id}
                  className="source-row"
                  data-source-id={source.id}
                >
                  <input
                    type="checkbox"
                    aria-label={`Select ${source.title}`}
                    disabled={source.status !== "ready"}
                    checked={selected.has(source.id)}
                    onChange={() => store.getState().toggleSource(source.id)}
                  />
                  <button
                    className="source-open"
                    type="button"
                    title={source.title}
                    disabled={source.status !== "ready"}
                    onClick={() => store.getState().inspect(source.id)}
                  >
                    <Icon size={17} />
                    <span>{source.title}</span>
                  </button>
                  <small
                    className="source-status"
                    data-status={source.status}
                    title={source.errorCode ?? undefined}
                  >
                    {source.status.replaceAll("_", " ")}
                  </small>
                </li>
              );
            })}
          </ul>
        )}
      </div>
      {adding && <AddSourceModal id={id} onClose={() => setAdding(false)} />}
    </>
  );
}
