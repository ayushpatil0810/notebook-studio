# 07 — Studio Artifacts, Note-to-Source Loop & Audio Overviews

## 1. Artifact Architecture

Every item in the right-hand **Studio** panel is a first-class row in `artifacts` bound to:
- `source_snapshot_ids`: exact array of `source_id`s checked when the artifact was created.
- `prompt_version`: semver tag (e.g., `"study-guide-v1.0"`) for reproducibility and eval tracking.
- `payload`: Zod-validated JSONB matching the artifact type.

### Supported Artifact Payloads (`packages/shared/src/artifact-schemas.ts`)

| Artifact Type | Payload Schema | UI Renderer |
|---|---|---|
| `note` | `{ markdown: string, sourceMessageId?: string }` | Editable Markdown editor + **"Convert to Source"** button |
| `study_guide` | `{ title, shortAnswerQuestions: Array<{q, a, refs}>, essayPrompts: string[], glossary: Array<{term, definition, refs}> }` | Collapsible study cards + PDF/Markdown export |
| `timeline` | `{ title, events: Array<{ dateLabel, headline, summary, refs: string[] }> }` | Chronological vertical timeline with clickable `[S#-C#]` citations |
| `faq` | `{ title, items: Array<{ question, answer, refs: string[] }> }` | Accordion FAQ with inline citations |
| `mind_map` | `{ rootId: string, nodes: Array<{ id, label, summary, parentId?, refs }>, edges: Array<{ id, source, target }> }` | Interactive **React Flow (`@xyflow/react`)** canvas; clicking a node opens a grounded summary or asks chat to expand that branch |
| `audio_overview` | `{ title, durationSeconds, script: Array<{ id, speaker: "HostA" | "HostB", text, sourceRefs: string[], startSec?: number, endSec?: number }>, faithfulnessScore: number }` | **WaveSurfer.js** audio player + synchronized auto-scrolling transcript |

## 2. Converting Chat Answers & Notes Back Into Sources

1. **Pin Chat to Note:** Clicking **"Save to Note"** on any assistant message calls `POST /api/notebooks/:id/artifacts` with `type: "note"`, copying the Markdown + citation list into `artifacts`.
2. **Convert Note to Source (`POST /api/notebooks/:id/artifacts/:artifactId/promote`):**
   - Creates a new row in `sources` with `type = 'note'`, `origin_artifact_id = artifact.id`, `title = artifact.title`, `extracted_markdown = artifact.payload.markdown`.
   - Enqueues a lightweight ingestion job (skips R2 download, ClamAV, and SSRF proxy; runs sanitizer, structure chunking, embedding, and cache invalidation).
   - Once `ready`, the promoted Note appears in the left Sources panel and is immediately citable in future chat turns and Audio Overviews.

## 3. Three-Stage Audio Overview Worker Pipeline (`apps/worker/src/queues/audio-overview.ts`)

Audio generation is asynchronous, quota-metered, and protected by a **Pre-TTS Faithfulness Gate** so you never waste expensive TTS credits on hallucinated scripts.

### Stage 1: Grounded Dialogue Script Generation (`status = 'generating'`)
- Load active sources via the Context Router (preferring full `<200k` source text; for `>=200k` notebooks, run map-reduce chapter summaries first so global themes are preserved).
- Call flagship model with `docs/prompts/audio-overview-script-prompt.md` and Zod structured output:
  - Target length: configurable (`short ~3 min / 450 words`, `standard ~7 min / 1,100 words`, `deep ~12 min / 1,800 words`).
  - Two distinct personas: **HostA (Alex — analytical synthesizer)** and **HostB (Sam — curious questioner who connects concrete details)**.
  - Every factual turn MUST list `sourceRefs: string[]` (`["S1-C4"]`).

### Stage 2: Pre-TTS Faithfulness Gate (`status = 'verifying'`)
- Call fast-tier verifier model with each script turn + the exact text of its `sourceRefs`.
- Output schema: `{ overallScore: number, unsupportedTurns: Array<{ turnId, reason, suggestedFix }> }`.
- If `unsupportedTurns.length > 0` or `overallScore < 0.90`:
  - Run **one** targeted rewrite pass fixing only the flagged turns against the cited passages.
  - Re-score; if still below `0.85`, strip unsupported claims and log a warning to Langfuse.

### Stage 3: Concurrent Multi-Voice TTS & FFmpeg Mastering (`status = 'synthesizing'`)
1. Map speakers to distinct voice IDs (configurable provider adapter supporting **ElevenLabs**, **Gemini TTS**, or **OpenAI `gpt-4o-mini-tts`**).
2. Synthesize each dialogue turn to temp WAV/MP3 files with a concurrency limiter (`p-limit(4)`) and retry on 429/5xx.
3. Measure exact duration of every segment (`ffprobe`) to compute accurate `startSec` and `endSec` timestamps for the synchronized UI transcript.
4. Concatenate segments using `fluent-ffmpeg`:
   - Insert `250ms–450ms` silence padding (`anullsrc`) between speaker turns for natural cadence.
   - Apply EBU R128 loudness normalization: `-af loudnorm=I=-16:TP=-1.5:LRA=11`.
   - Encode final mono/stereo MP3 (`128 kbps`, `44.1 kHz`).
5. Upload final MP3 to R2 at `audio/{tenantId}/{notebookId}/{artifactId}.mp3`.
6. Clean up temp files in `finally {}` block.
7. Update `artifacts` (`status = 'ready'`, `audio_key`, `audio_duration_seconds`, timestamped `payload.script`), record `audio_seconds` in `usage_ledger`, and emit SSE event `artifact.updated`.
