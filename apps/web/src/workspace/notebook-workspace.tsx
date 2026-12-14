"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  ArrowLeft,
  AudioLines,
  BookOpen,
  FileText,
  Library,
  MessageSquare,
  Settings2,
  Sparkles,
} from "lucide-react";
import Link from "next/link";
import {
  useEffect,
  useState,
  useSyncExternalStore,
  type FormEvent,
  type ReactNode,
} from "react";
import { Group, Panel, Separator } from "react-resizable-panels";
import { useStore } from "zustand";
import { api, messageFor, notebookUrl } from "./api";
import { createWorkspaceState, type Pane, type WorkspaceStore } from "./state";
import type { NotebookDetail } from "./types";
import { notebookKey, useNotebookEvents } from "./use-notebook-events";

const desktopQuery = "(min-width: 1024px)";
const panes = [
  { id: "sources", title: "Sources", Icon: Library },
  { id: "chat", title: "Chat", Icon: MessageSquare },
  { id: "studio", title: "Studio", Icon: Sparkles },
] as const;
function subscribe(callback: () => void) {
  const media = matchMedia(desktopQuery);
  media.addEventListener("change", callback);
  return () => media.removeEventListener("change", callback);
}

export function PaneHeader({
  pane,
  children,
}: {
  pane: Pane;
  children?: ReactNode;
}) {
  const { title, Icon } = panes.find(({ id }) => id === pane) ?? panes[1];
  return (
    <header className="pane-heading">
      <div className="pane-title">
        <Icon size={18} aria-hidden="true" />
        <h2>{title}</h2>
      </div>
      {children}
    </header>
  );
}

function PaneLayout({
  content,
  store,
}: {
  content: Record<Pane, ReactNode>;
  store: WorkspaceStore;
}) {
  const active = useStore(store, (state) => state.pane);
  const desktop = useSyncExternalStore(
    subscribe,
    () => matchMedia(desktopQuery).matches,
    () => true,
  );
  if (!desktop)
    return (
      <>
        <div className="mobile-content">
          {panes.map(({ id }) => (
            <section
              key={id}
              className="pane mobile-pane"
              aria-label={id}
              hidden={active !== id}
            >
              {content[id]}
            </section>
          ))}
        </div>
        <nav className="workspace-tabs" aria-label="Workspace sections">
          {panes.map(({ id, title, Icon }) => (
            <button
              key={id}
              type="button"
              aria-pressed={active === id}
              onClick={() => store.getState().setPane(id)}
            >
              <Icon size={19} aria-hidden="true" />
              {title}
            </button>
          ))}
        </nav>
      </>
    );
  return (
    <Group
      orientation="horizontal"
      className="pane-layout"
      defaultLayout={{ sources: 24, chat: 49, studio: 27 }}
    >
      <Panel id="sources" minSize="218px" maxSize="45%">
        <section className="pane side-pane" aria-label="Sources">
          {content.sources}
        </section>
      </Panel>
      <Separator
        className="pane-separator"
        aria-label="Resize Sources and Chat"
      />
      <Panel id="chat" minSize="350px">
        <section className="pane chat-pane" aria-label="Chat">
          {content.chat}
        </section>
      </Panel>
      <Separator
        className="pane-separator"
        aria-label="Resize Chat and Studio"
      />
      <Panel id="studio" minSize="238px" maxSize="45%">
        <section className="pane side-pane" aria-label="Studio">
          {content.studio}
        </section>
      </Panel>
    </Group>
  );
}

function TopBar({
  id,
  detail,
  store,
}: {
  id: string;
  detail: NotebookDetail;
  store: WorkspaceStore;
}) {
  const client = useQueryClient();
  const [editing, setEditing] = useState(false);
  const [settings, setSettings] = useState(false);
  const selected = useStore(store, (state) => state.activeSourceIds);
  const strict = useStore(store, (state) => state.strictGrounding);
  const threshold = detail.tokenThreshold ?? 200_000;
  const tokens = detail.sources.reduce(
    (sum, source) =>
      selected.has(source.id) && source.status === "ready"
        ? sum + source.tokenCount
        : sum,
    0,
  );
  const rename = useMutation({
    mutationFn: (title: string) =>
      api<{ notebook: NotebookDetail["notebook"] }>(notebookUrl(id), {
        method: "PATCH",
        body: JSON.stringify({ title }),
      }),
    onSuccess: ({ notebook }) => {
      client.setQueryData<NotebookDetail>(
        notebookKey(id),
        (old) => old && { ...old, notebook },
      );
      void client.invalidateQueries({ queryKey: ["notebooks"] });
      setEditing(false);
    },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const title = new FormData(event.currentTarget).get("title");
    if (typeof title === "string" && title.trim()) rename.mutate(title.trim());
  }
  return (
    <header className="workspace-bar">
      <Link className="button quiet back-link" href="/">
        <ArrowLeft size={17} />
        <span>Notebooks</span>
      </Link>
      <span className="bar-divider" />
      {editing ? (
        <form className="rename-form" onSubmit={submit}>
          <input
            name="title"
            aria-label="Notebook title"
            defaultValue={detail.notebook.title}
            maxLength={120}
            required
            onKeyDown={(event) => {
              if (event.key === "Escape") setEditing(false);
            }}
          />
          <button className="button" disabled={rename.isPending}>
            Save
          </button>
          <button
            type="button"
            className="button quiet"
            onClick={() => setEditing(false)}
          >
            Cancel
          </button>
          {rename.error && <span role="alert">{messageFor(rename.error)}</span>}
        </form>
      ) : (
        <h1>
          <button
            className="title-button"
            title="Rename notebook"
            onClick={() => setEditing(true)}
          >
            {detail.notebook.title}
          </button>
        </h1>
      )}
      <span className="bar-spacer" />
      <span
        className="token-pill"
        title={`${tokens.toLocaleString()} selected tokens`}
      >
        <span className="indicator" />
        {tokens >= threshold ? "Hybrid search" : "Full context"}
      </span>
      <div className="settings-wrap">
        <button
          className="button icon-button quiet"
          aria-label="Notebook settings"
          aria-expanded={settings}
          onClick={() => setSettings(!settings)}
        >
          <Settings2 size={18} />
        </button>
        {settings && (
          <div className="settings-popover">
            <label className="check-label">
              <input
                type="checkbox"
                checked={strict}
                onChange={(event) =>
                  store.getState().setGrounding(event.currentTarget.checked)
                }
              />{" "}
              Strict grounding
            </label>
            <p>Keep answers within your selected sources.</p>
          </div>
        )}
      </div>
    </header>
  );
}

function WorkspaceContent({
  id,
  detail,
  store,
}: {
  id: string;
  detail: NotebookDetail;
  store: WorkspaceStore;
}) {
  const connected = useNotebookEvents(id);
  const selected = useStore(store, (state) => state.activeSourceIds);
  useEffect(
    () => store.getState().syncSources(detail.sources),
    [detail.sources, store],
  );
  const ready = detail.sources.filter(({ status }) => status === "ready");
  return (
    <div className="workspace">
      <TopBar id={id} detail={detail} store={store} />
      <PaneLayout
        store={store}
        content={{
          sources: (
            <>
              <PaneHeader pane="sources">
                <span
                  className="live-marker"
                  title={
                    connected
                      ? "Live updates connected"
                      : "Reconnecting live updates"
                  }
                  data-live={connected}
                />
              </PaneHeader>
              <div className="pane-scroll">
                <label className="check-label source-select-all">
                  <input
                    type="checkbox"
                    checked={
                      ready.length > 0 &&
                      ready.every(({ id }) => selected.has(id))
                    }
                    disabled={!ready.length}
                    onChange={() =>
                      store.getState().toggleAll(ready.map(({ id }) => id))
                    }
                  />
                  Select all{" "}
                  <span className="count-number">
                    {selected.size}/{ready.length}
                  </span>
                </label>
                {detail.sources.length === 0 && (
                  <div className="panel-empty">
                    <BookOpen size={23} />
                    <p>Add a source to start exploring.</p>
                  </div>
                )}
                <ul className="source-list">
                  {detail.sources.map((source) => (
                    <li className="source-row" key={source.id}>
                      <label className="check-label">
                        <input
                          type="checkbox"
                          aria-label={`Select ${source.title}`}
                          disabled={source.status !== "ready"}
                          checked={selected.has(source.id)}
                          onChange={() =>
                            store.getState().toggleSource(source.id)
                          }
                        />
                        <FileText size={17} />
                        <span>{source.title}</span>
                      </label>
                      <small
                        className="source-status"
                        data-status={source.status}
                      >
                        {source.status.replaceAll("_", " ")}
                      </small>
                    </li>
                  ))}
                </ul>
              </div>
            </>
          ),
          chat: (
            <>
              <PaneHeader pane="chat" />
              <div className="pane-scroll chat-welcome">
                <span className="welcome-icon">
                  <BookOpen size={28} />
                </span>
                <h2>{detail.notebook.title}</h2>
                <p>
                  {detail.notebook.description ??
                    "Ask questions about your sources and follow citations back to the evidence."}
                </p>
              </div>
            </>
          ),
          studio: (
            <>
              <PaneHeader pane="studio" />
              <div className="pane-scroll studio-content">
                <div className="audio-intro">
                  <AudioLines size={24} />
                  <h3>Audio Overview</h3>
                  <p>Listen to a two-host briefing of your selected sources.</p>
                </div>
                {detail.artifacts.map(({ id, title, status }) => (
                  <p key={id}>
                    {title} <small>{status}</small>
                  </p>
                ))}
              </div>
            </>
          ),
        }}
      />
    </div>
  );
}

export function NotebookWorkspace({ id }: { id: string }) {
  const [store] = useState(createWorkspaceState);
  const detail = useQuery({
    queryKey: notebookKey(id),
    queryFn: () => api<NotebookDetail>(notebookUrl(id)),
  });
  if (detail.isPending)
    return (
      <main className="workspace-state">
        <p role="status">Loading notebook…</p>
      </main>
    );
  if (!detail.data)
    return (
      <main className="workspace-state">
        <div>
          <h1>Notebook unavailable</h1>
          <p role="alert">{messageFor(detail.error)}</p>
          <Link className="button" href="/">
            Back to notebooks
          </Link>
        </div>
      </main>
    );
  return <WorkspaceContent id={id} detail={detail.data} store={store} />;
}
