"use client";

import dagre from "@dagrejs/dagre";
import {
  artifactPayloadSchemas,
  type GeneratedArtifactType,
} from "@repo/shared/artifact-schemas";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Background,
  Controls,
  ReactFlow,
  type Edge,
  type Node,
} from "@xyflow/react";
import {
  AudioLines,
  BookOpen,
  CalendarDays,
  ChevronRight,
  CircleHelp,
  Download,
  GitFork,
  NotebookPen,
  Plus,
  Printer,
  Sparkles,
} from "lucide-react";
import { useMemo, useState, type ReactNode } from "react";
import { useStore } from "zustand";
import {
  api,
  messageFor,
  notebookUrl,
  WorkspaceRequestError,
} from "@web/workspace/api";
import { WorkspaceDialog } from "@web/workspace/dialog";
import type { WorkspaceStore } from "@web/workspace/state";
import type { NotebookDetail, WorkspaceArtifact } from "@web/workspace/types";
import { notebookKey } from "@web/workspace/use-notebook-events";
import { SafeMarkdown } from "../chat/safe-markdown";
import { chunkUrl, type ChunkPage } from "../sources/source-viewer";
import { AudioOverviewPlayer } from "./audio-overview-player";
import { NoteEditorDrawer } from "./note-editor-drawer";

const choices = [
  { type: "study_guide", label: "Study Guide", Icon: BookOpen, tone: "fern" },
  { type: "timeline", label: "Timeline", Icon: CalendarDays, tone: "ochre" },
  { type: "faq", label: "FAQ", Icon: CircleHelp, tone: "sky" },
  { type: "mind_map", label: "Mind Map", Icon: GitFork, tone: "lilac" },
] as const;
const names = {
  note: "Note",
  study_guide: "Study Guide",
  timeline: "Timeline",
  faq: "FAQ",
  mind_map: "Mind Map",
  audio_overview: "Audio Overview",
} as const;

type MindMap = ReturnType<typeof artifactPayloadSchemas.mind_map.parse>;
type StudyGuide = ReturnType<typeof artifactPayloadSchemas.study_guide.parse>;
type ReferenceButtons = (refs: string[]) => ReactNode;

function MindMapView({
  map,
  refs,
  ask,
}: {
  map: MindMap;
  refs: ReferenceButtons;
  ask(question: string): void;
}) {
  const [selected, setSelected] = useState<string>(map.rootId);
  const { nodes, edges } = useMemo(() => {
    const layout = new dagre.graphlib.Graph();
    layout.setGraph({ rankdir: "LR", nodesep: 25, ranksep: 50 });
    layout.setDefaultEdgeLabel(() => ({}));
    for (const node of map.nodes)
      layout.setNode(node.id, { width: 155, height: 52 });
    for (const edge of map.edges) layout.setEdge(edge.source, edge.target);
    dagre.layout(layout);
    return {
      nodes: map.nodes.map((node): Node => {
        const point = layout.node(node.id);
        return {
          id: node.id,
          position: { x: point.x - 77.5, y: point.y - 26 },
          data: { label: node.label },
          draggable: false,
          className: node.id === map.rootId ? "mind-map-root" : "mind-map-leaf",
          style: { width: 155, height: 52 },
        };
      }),
      edges: map.edges.map((edge): Edge => ({ ...edge, type: "smoothstep" })),
    };
  }, [map]);
  const node = map.nodes.find(({ id }) => id === selected);
  return (
    <div className="mind-map-layout">
      <div className="mind-map-canvas">
        <ReactFlow
          nodes={nodes}
          edges={edges}
          fitView
          fitViewOptions={{ padding: 0.18, maxZoom: 1.35 }}
          minZoom={0.18}
          nodesConnectable={false}
          edgesReconnectable={false}
          onNodeClick={(_, node) => setSelected(node.id)}
          nodesFocusable
        >
          <Background gap={21} color="#d3ddd5" />
          <Controls showInteractive={false} />
        </ReactFlow>
      </div>
      {node && (
        <section className="mind-map-detail">
          <label>
            Explore a topic
            <select
              value={node.id}
              onChange={(event) => setSelected(event.target.value)}
            >
              {map.nodes.map(({ id, label }) => (
                <option key={id} value={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          <h3>{node.label}</h3>
          <SafeMarkdown markdown={node.summary} />
          {refs(node.refs)}
          <button
            className="button"
            type="button"
            onClick={() =>
              ask(`What do the selected sources say about ${node.label}?`)
            }
          >
            Ask Chat about this topic
          </button>
        </section>
      )}
    </div>
  );
}

function saveGuide(guide: StudyGuide) {
  const links = (refs: string[]) => refs.map((code) => `[${code}]`).join("");
  const markdown = [
    `# ${guide.title}`,
    "## Short-answer questions",
    ...guide.shortAnswerQuestions.map(
      ({ q, a, refs }) => `### ${q}\n\n${a} ${links(refs)}`,
    ),
    "## Essay prompts",
    ...guide.essayPrompts.map((prompt) => `- ${prompt}`),
    "## Glossary",
    ...guide.glossary.map(
      ({ term, definition, refs }) =>
        `- **${term}** — ${definition} ${links(refs)}`,
    ),
  ].join("\n\n");
  const url = URL.createObjectURL(
    new Blob([markdown], { type: "text/markdown;charset=utf-8" }),
  );
  const link = document.createElement("a");
  link.href = url;
  link.download = "study-guide.md";
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1_000);
}

function ArtifactViewer({
  id,
  detail,
  artifact,
  store,
}: {
  id: string;
  detail: NotebookDetail;
  artifact: WorkspaceArtifact;
  store: WorkspaceStore;
}) {
  const close = () => store.getState().openArtifact(null);
  const parsed = artifactPayloadSchemas[artifact.type].safeParse(
    artifact.payload,
  );
  const inspect = useMutation({
    mutationFn: async (code: string) => {
      const ordinal = Number(/^S(\d+)-C\d+$/u.exec(code)?.[1]);
      const source = detail.sources.find(
        ({ sourceOrdinal, status }) =>
          sourceOrdinal === ordinal && status === "ready",
      );
      if (!source)
        throw new WorkspaceRequestError(
          404,
          "This cited source is no longer available.",
        );
      const result = await api<ChunkPage>(chunkUrl(id, source.id, 1, code));
      const record = result.chunks.find(({ chunkCode }) => chunkCode === code);
      if (!record)
        throw new WorkspaceRequestError(
          404,
          "This cited passage is no longer available.",
        );
      return record;
    },
    onSuccess: (record) => {
      close();
      store.getState().inspect(record.sourceId, record);
    },
  });
  const refs: ReferenceButtons = (codes) =>
    codes.length > 0 && (
      <div className="artifact-refs" aria-label="Source references">
        {[...new Set(codes)].map((code) => (
          <button
            type="button"
            key={code}
            className="citation-badge"
            aria-label={`Open source citation ${code}`}
            disabled={inspect.isPending}
            onClick={() => inspect.mutate(code)}
          >
            [{code}]
          </button>
        ))}
      </div>
    );

  if (!parsed.success)
    return (
      <WorkspaceDialog title={artifact.title} onClose={close}>
        <p role="alert" className="inline-error">
          This artifact has no available content.
        </p>
      </WorkspaceDialog>
    );
  const payload = parsed.data;
  if (artifact.type === "note" && "markdown" in payload)
    return (
      <NoteEditorDrawer
        id={id}
        artifact={artifact}
        initialMarkdown={payload.markdown}
        onClose={close}
      />
    );

  let content: ReactNode;
  if (artifact.type === "audio_overview" && "script" in payload) {
    content = (
      <AudioOverviewPlayer
        id={id}
        artifactId={artifact.id}
        overview={payload}
        referenceButtons={refs}
      />
    );
  } else if (
    artifact.type === "study_guide" &&
    "shortAnswerQuestions" in payload
  ) {
    content = (
      <div className="stack artifact-reader">
        <div className="export-actions">
          <button
            className="button"
            type="button"
            onClick={() => saveGuide(payload)}
          >
            <Download size={15} />
            Markdown
          </button>
          <button
            type="button"
            className="button"
            onClick={() => window.print()}
          >
            <Printer size={15} />
            Print or save PDF
          </button>
        </div>
        <h3>Short-answer questions</h3>
        {payload.shortAnswerQuestions.map(({ q, a, refs: codes }, index) => (
          <details key={index} open={index === 0}>
            <summary>{q}</summary>
            <SafeMarkdown markdown={a} />
            {refs(codes)}
          </details>
        ))}
        {payload.essayPrompts.length > 0 && (
          <>
            <h3>Essay prompts</h3>
            <ul>
              {payload.essayPrompts.map((prompt, index) => (
                <li key={index}>
                  <SafeMarkdown markdown={prompt} />
                </li>
              ))}
            </ul>
          </>
        )}
        {payload.glossary.length > 0 && (
          <>
            <h3>Glossary</h3>
            <dl>
              {payload.glossary.map(
                ({ term, definition, refs: codes }, index) => (
                  <div key={index}>
                    <dt>{term}</dt>
                    <dd>
                      <SafeMarkdown markdown={definition} />
                      {refs(codes)}
                    </dd>
                  </div>
                ),
              )}
            </dl>
          </>
        )}
      </div>
    );
  } else if (artifact.type === "timeline" && "events" in payload) {
    content = (
      <ol className="timeline-list">
        {payload.events.map(
          ({ dateLabel, headline, summary, refs: codes }, index) => (
            <li key={index}>
              <time>{dateLabel}</time>
              <h3>{headline}</h3>
              <SafeMarkdown markdown={summary} />
              {refs(codes)}
            </li>
          ),
        )}
      </ol>
    );
  } else if (artifact.type === "faq" && "items" in payload) {
    content = (
      <div className="stack artifact-reader">
        {payload.items.map(({ question, answer, refs: codes }, index) => (
          <details key={index} open={index === 0}>
            <summary>{question}</summary>
            <SafeMarkdown markdown={answer} />
            {refs(codes)}
          </details>
        ))}
      </div>
    );
  } else if (artifact.type === "mind_map" && "nodes" in payload) {
    content = (
      <MindMapView
        map={payload}
        refs={refs}
        ask={(question) => {
          close();
          store.getState().ask(question);
        }}
      />
    );
  }
  return (
    <WorkspaceDialog
      title={artifact.title}
      onClose={close}
      wide={artifact.type === "mind_map"}
    >
      {inspect.error && (
        <p role="alert" className="inline-error">
          {messageFor(inspect.error)}
        </p>
      )}
      {content}
    </WorkspaceDialog>
  );
}

export function StudioPane({
  id,
  detail,
  store,
}: {
  id: string;
  detail: NotebookDetail;
  store: WorkspaceStore;
}) {
  const client = useQueryClient();
  const selected = useStore(store, (state) => state.activeSourceIds);
  const artifactId = useStore(store, (state) => state.activeArtifactId);
  const active = detail.artifacts.find(({ id }) => id === artifactId);
  const eligible = detail.sources.filter(
    ({ id, status }) => selected.has(id) && status === "ready",
  );
  const make = useMutation({
    mutationFn: (type: GeneratedArtifactType | "note") =>
      api<{ artifact: WorkspaceArtifact }>(`${notebookUrl(id)}/artifacts`, {
        method: "POST",
        body: JSON.stringify(
          type === "note"
            ? { type }
            : { type, activeSourceIds: eligible.map(({ id }) => id) },
        ),
      }),
    onSuccess: ({ artifact }) => {
      client.setQueryData<NotebookDetail>(
        notebookKey(id),
        (old) =>
          old && {
            ...old,
            artifacts: [
              ...old.artifacts.filter(({ id }) => id !== artifact.id),
              artifact,
            ],
          },
      );
      void client.invalidateQueries({ queryKey: notebookKey(id) });
      if (artifact.type === "note") store.getState().openArtifact(artifact.id);
    },
  });
  const disabled = make.isPending || eligible.length === 0;
  return (
    <>
      <header className="pane-heading">
        <div className="pane-title">
          <Sparkles size={18} />
          <h2>Studio</h2>
        </div>
      </header>
      <div className="pane-scroll studio-content">
        <section className="audio-intro">
          <span className="audio-icon">
            <AudioLines size={24} />
          </span>
          <h3>Audio Overview</h3>
          <p>Listen to a two-host briefing of your selected sources.</p>
          <button
            className="button primary"
            type="button"
            onClick={() => make.mutate("audio_overview")}
            disabled={disabled}
          >
            <Plus size={15} />
            Generate audio
          </button>
        </section>
        <div className="studio-tools">
          {choices.map(({ type, label, Icon, tone }) => (
            <button
              type="button"
              className="studio-tool"
              data-tone={tone}
              key={type}
              disabled={disabled}
              onClick={() => make.mutate(type)}
            >
              <Icon size={18} />
              <span>{label}</span>
              <Plus size={13} />
            </button>
          ))}
        </div>
        {eligible.length === 0 && (
          <p className="studio-hint">
            Select a ready source to generate an artifact.
          </p>
        )}
        {make.error && (
          <p role="alert" className="inline-error">
            {messageFor(make.error)}
          </p>
        )}
        <section className="saved-artifacts">
          <header>
            <h3>Saved work</h3>
            <button
              className="button quiet"
              type="button"
              disabled={make.isPending}
              onClick={() => make.mutate("note")}
            >
              <Plus size={15} />
              New note
            </button>
          </header>
          {detail.artifacts.length === 0 && (
            <p className="muted">Notes and generated artifacts appear here.</p>
          )}
          <ul>
            {[...detail.artifacts].reverse().map((artifact) => (
              <li key={artifact.id} className="artifact-row">
                <button
                  className="artifact-open"
                  type="button"
                  disabled={artifact.status !== "ready"}
                  onClick={() => store.getState().openArtifact(artifact.id)}
                >
                  {artifact.type === "audio_overview" ? (
                    <AudioLines size={18} />
                  ) : (
                    <NotebookPen size={17} />
                  )}
                  <span>
                    <strong>{artifact.title}</strong>
                    <small>
                      {names[artifact.type]}
                      {artifact.status !== "ready"
                        ? ` · ${artifact.status}`
                        : ""}
                    </small>
                  </span>
                  {artifact.status === "ready" && <ChevronRight size={15} />}
                </button>
                {artifact.status === "failed" && artifact.errorMessage && (
                  <small className="inline-error">
                    {artifact.errorMessage}
                  </small>
                )}
              </li>
            ))}
          </ul>
        </section>
      </div>
      {active?.status === "ready" && (
        <ArtifactViewer
          key={active.id}
          id={id}
          detail={detail}
          artifact={active}
          store={store}
        />
      )}
    </>
  );
}
