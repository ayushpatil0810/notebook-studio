# 10 — Frontend Architecture & 3-Pane UX Specification

## 1. Workspace Layout (`apps/web/app/(workspace)/notebooks/[id]/page.tsx`)

Desktop (`>= 1024px`) renders a resizable 3-pane workspace (using `react-resizable-panels`):

```text
┌──────────────────────────────────────────────────────────────────────────────────┐
│ TopBar: [← Notebooks]  [Editable Notebook Title]   [Token Budget Pill] [Settings]│
├──────────────────────┬────────────────────────────────────┬──────────────────────┤
│ LEFT PANE (Sources)  │ CENTER PANE (Grounded Chat)        │ RIGHT PANE (Studio)  │
│                      │                                    │                      │
│ [+ Add Source]       │ • Notebook Overview & Starter Qs   │ [Audio Overview Card]│
│ [x] Select All (8/8) │ • Streaming Assistant Messages     │  ▶ WaveSurfer Player │
│                      │   with interactive [1] [2] badges  │  + Sync Transcript   │
│ [x] Paper_A.pdf  [✓] │ • Action Bar per answer:           │                      │
│ [x] Paper_B.pdf  [✓] │   [Copy] [Save to Note]            │ [Create Artifact]    │
│ [ ] Podcast.mp3  [⟳] │                                    │ • Study Guide        │
│                      │ ────────────────────────────────── │ • Timeline           │
│ (When citation is    │ [Ask across 7 selected sources...] │ • FAQ                │
│  clicked, smoothly   │ [Strict Grounding: ON]    [Send ↑] │ • Mind Map           │
│  swaps to Source     │                                    │                      │
│  Viewer + Highlight) │                                    │ Saved Notes & Guides │
│                      │                                    │ • My Synthesis Note  │
│                      │                                    │   [Convert -> Source]│
└──────────────────────┴────────────────────────────────────┴──────────────────────┘
```

Mobile (`< 1024px`) collapses the three panes into bottom navigation tabs (`Sources` | `Chat` | `Studio`).

## 2. Client State Architecture

- **Server State:** `@tanstack/react-query` for notebooks, sources, artifacts, and messages.
- **Realtime Updates:** Single `useNotebookEvents(notebookId)` hook opens `EventSource('/api/notebooks/:id/events')` and updates React Query caches in place whenever `source.updated` or `artifact.updated` arrives (zero polling loops).
- **Workspace UI Store (`zustand`):**
  - `activeSourceIds: Set<string>` (initialized to all `status === 'ready'` sources).
  - `inspectorState: { mode: "list" } | { mode: "viewer", sourceId: string, highlightCitation?: CitationRecord }`.
  - `activeArtifactId: string | null` (opens modal/drawer for Mind Map, Study Guide, or Note editor).
- **Chat Streaming:** Vercel AI SDK `useChat` hook configured with `body: { activeSourceIds: Array.from(activeSourceIds), strictGrounding }`.

## 3. Token Mode Indicator (UX Transparency)

Compute `activeTokens = sum(selectedSources.tokenCount)` on the client and render a subtle pill in the chat composer:
- `< 200,000` tokens: `Full-Context Mode (142k / 200k tokens)` — informs user the AI is reading every word across selected sources.
- `>= 200,000` tokens: `Hybrid Search Mode (480k tokens)` — informs user semantic + keyword retrieval with reranking is active.

## 4. Key UI Components (`apps/web/components/`)

| Component | Responsibility |
|---|---|
| `sources/add-source-modal.tsx` | Drag-and-drop file upload (presigned PUT with progress bar), URL/YouTube input, raw Markdown paste |
| `sources/source-viewer.tsx` | Switches between `pdf-highlight-viewer.tsx` (`pdfjs-dist` canvas + normalized `bbox` overlay), `audio-transcript-viewer.tsx`, and `markdown-chunk-viewer.tsx` |
| `chat/safe-markdown.tsx` | `react-markdown` + `remark-gfm` + `rehype-sanitize`; strips `<img>`, intercepts `#cite-*` into `<CitationBadge />` |
| `chat/citation-badge.tsx` | Numbered pill `[1]` with Radix HoverCard excerpt preview; click sets `inspectorState` to open Source Viewer and scroll to highlight |
| `studio/audio-overview-player.tsx` | WaveSurfer.js player fetching Range-enabled signed R2 URL, playback speed (`1x–2x`), downloadable MP3, synced speaker transcript |
| `studio/mind-map-modal.tsx` | Interactive `@xyflow/react` graph with Dagre auto-layout; clicking a node triggers a side panel with source citations and *"Ask Chat about this topic"* |
| `studio/note-editor-drawer.tsx` | Markdown editor with autosave (`PATCH`) and one-click **"Convert to Source"** (`POST .../promote`) |
