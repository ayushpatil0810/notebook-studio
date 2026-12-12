# 00 — Project Overview & Product Requirements

## 1. Product Vision

Build **Notebook Studio**, a production-grade, multi-tenant TypeScript web application inspired by Google NotebookLM. Users create isolated research **Notebooks**, upload diverse knowledge sources (PDFs, Word docs, web articles, YouTube videos, audio recordings, raw notes), interrogate those sources with strictly grounded AI chat backed by clickable span-level citations, and synthesize reusable **Studio Artifacts**—including interactive Mind Maps, Study Guides, Timelines, FAQs, saved Notes (which can be promoted back into Sources), and two-host conversational **Audio Overviews**.

## 2. Core User Journeys

1. **Workspace & Source Onboarding:**
   - User creates a Notebook and uploads files (drag-and-drop direct to R2/S3) or pastes URLs/YouTube links.
   - Real-time status pills show pipeline progress (`queued -> scanning -> parsing -> indexing -> ready` or `failed` with actionable error).
   - Once ready, an economy-tier model generates a concise Source Guide (summary + key topics + 3 suggested starter questions).
2. **Selective Source Scoping:**
   - Each source in the left panel has an active checkbox (`activeSourceIds[]`).
   - Toggling sources immediately changes which sources participate in chat retrieval/context caching and Studio artifact generation.
3. **Grounded Multi-Source Chat & Citation Inspection:**
   - User asks narrow factual questions or cross-document synthesis questions (*"Compare the methodologies across all 10 uploaded papers"*).
   - Responses stream with inline citation badges `[1]`, `[2]`.
   - Clicking `[1]` opens the Source Viewer drawer/pane, jumps directly to the cited PDF page (highlighting the exact bounding box) or seeks the audio player to `timestamp_start`.
   - If the answer is absent from selected sources, the assistant explicitly states: *"I couldn't find information about that in your selected sources."*
4. **Studio Artifacts & Note-to-Source Flywheel:**
   - User clicks one-click generators in the right Studio panel: **Study Guide**, **Timeline**, **FAQ**, **Mind Map**, **Audio Overview**.
   - Users can pin any chat answer as a saved **Note**, edit Notes in Markdown, or click **Convert Note to Source** so synthesized insights become citable primary material.
5. **Two-Host Audio Overviews:**
   - Background worker drafts a grounded conversational script between two distinct AI hosts, passes it through a **faithfulness verification gate**, synthesizes voices concurrently, stitches and loudness-normalizes the MP3, and streams it in an interactive waveform player with synchronized transcript.

## 3. Non-Functional Requirements & Production Targets

| Metric | Target | Notes |
|---|---|---|
| Time to First Token (Chat) | `< 1.5s` (cached `<200k`), `< 2.5s` (hybrid RAG) | Measured p95 excluding cold worker spin-up |
| Guardrail Overhead (Chat Input) | `< 150ms` p95 (hard timeout `800ms`) | Deterministic checks `< 5ms` |
| Tenant Isolation | `100%` (Zero cross-tenant leakage) | Enforced at PostgreSQL RLS + signed storage URLs |
| Citation Validity | `100%` structural validity (`allowedChunkIds`) | Invalid IDs stripped live in stream middleware |
| Grounding Faithfulness (Evals) | `>= 0.95` Faithfulness, `>= 0.92` Citation Precision | Measured nightly on golden corpus |
| Max Upload Size | `50 MB` per PDF/DOCX, `200 MB` per audio file | Enforced via presigned PUT policy + worker |
| Max Sources per Notebook | `50` sources (free), `300` sources (pro) | Configurable per tenant plan in Redis/DB |

## 4. Explicit Non-Goals (Out of Scope for v1.0)

- Real-time CRDT multi-user collaborative editing inside a single notebook (notebooks are tenant/user scoped; read-only sharing can be added in v1.1).
- Autonomous internet web-browsing during chat (chat is strictly grounded in selected notebook sources unless the user explicitly imports a URL as a source).
- Executing arbitrary user-uploaded code inside chat.
- Native mobile apps (responsive web desktop-first 3-pane layout with mobile drawer tabs).
