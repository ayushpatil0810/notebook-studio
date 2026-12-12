# 06 — Exact Inline Citations & Interactive Source Viewer

## 1. End-to-End Citation Protocol

Users trust NotebookLM because every factual assertion links directly to the exact passage in the source document.

### Step 1: Prompt Addressing Format
Every chunk placed into either Mode A (`<200k`) or Mode B (`>=200k`) is rendered inside its source's XML block with a deterministic bracket tag:

```xml
<src_9a3f21c0 id="S1" title="Q3_Financial_Report.pdf">
[S1-C1] (Page 1) Revenue grew 18.4% YoY to $412M, driven primarily by enterprise seat expansion.
[S1-C2] (Page 2) Operating margin narrowed by 110 bps due to GPU cluster commitments.
</src_9a3f21c0>
```

### Step 2: Strict Model Syntax
The system prompt (`docs/prompts/grounded-chat-system.md`) instructs the model:
- Attach inline citations immediately after the supported clause using exact chunk codes: `[S1-C1]` or multiple adjacent brackets `[S1-C1][S2-C8]` (never combine inside one bracket like `[S1-C1, S2-C8]`).
- Never invent or extrapolate chunk codes.
- If a user asks something unsupported by the sources, respond explicitly that the selected sources do not contain that information.

### Step 3: Live Streaming Verification (`packages/ai/src/middleware/guardrails.ts`)
During `wrapStream`, a `TransformStream` scans buffered output:
- Matches `/\[(S\d+-C\d+)\]/g`.
- Checks `ctx.allowedChunkIds.has(code)`:
  - **Valid:** passes `[S1-C1]` through to the client and adds `code` to `usedCitationCodes`.
  - **Hallucinated / Out-of-scope:** strips the invalid tag cleanly and increments `guardrailMeta.strippedInvalidCitations`.
- Also normalizes comma-separated mistakes like `[S1-C1, S1-C2]` into `[S1-C1][S1-C2]` before validating each code individually.

### Step 4: Client Stream Envelope
Using Vercel AI SDK v7 UI Message Streams (`createUIMessageStream`), the chat route sends:
1. Initial metadata data chunk (`type: "data-citation-map"`) containing the dictionary of all candidate `CitationRecord`s for the turn (or flushed on finish with only `usedCitationCodes` to minimize payload).
2. Text deltas containing verified `[S#-C#]` tokens.
3. On completion, the assistant message + resolved `citations: CitationRecord[]` are persisted to `messages`.

## 2. Frontend Citation Badge Mapping (`packages/shared/src/citations.ts`)

Transform internal codes (`[S1-C4]`, `[S3-C12]`) into clean sequential human numbers (`[1]`, `[2]`) per assistant message:

```ts
export interface DisplayCitation {
  displayNumber: number; // 1, 2, 3...
  chunkCode: string;     // "S1-C4"
  record: CitationRecord;
}

export function extractDisplayCitations(
  markdown: string,
  lookup: Record<string, CitationRecord>
): { normalizedMarkdown: string; ordered: DisplayCitation[] } {
  const codeToNum = new Map<string, number>();
  const ordered: DisplayCitation[] = [];

  const normalizedMarkdown = markdown.replace(/\[(S\d+-C\d+)\]/g, (_match, code: string) => {
    const record = lookup[code];
    if (!record) return "";
    let num = codeToNum.get(code);
    if (!num) {
      num = ordered.length + 1;
      codeToNum.set(code, num);
      ordered.push({ displayNumber: num, chunkCode: code, record });
    }
    // Render as a safe custom markdown link intercepted by ReactMarkdown `a` component
    return `[${num}](#cite-${encodeURIComponent(code)})`;
  });

  return { normalizedMarkdown, ordered };
}
```

## 3. Interactive Source Viewer Behaviors

When a user hovers or clicks badge `[1]` (`href="#cite-S1-C4"`):
- **Hover Tooltip:** Displays `sourceTitle`, `Page N` (or `mm:ss`), and a 200-character preview of `record.excerpt`.
- **Click Action (by Source Type):**
  - **PDF (`pdfjs-dist`):** Opens Source Viewer pane -> fetches short-lived signed R2 URL (`GET /api/sources/:sourceId/file-url`, 5-min TTL) -> scrolls PDF canvas smoothly to `record.pageNumber` -> paints translucent amber highlight rectangle using normalized `record.bbox` (`left = bbox.x * canvasWidth`, `top = bbox.y * canvasHeight`, `width = bbox.w * canvasWidth`, `height = bbox.h * canvasHeight`). If `bbox` is null, falls back to PDF.js text-layer match on `record.excerpt.slice(0, 60)`.
  - **Audio / YouTube:** Opens media player -> seeks directly to `record.timestampStart` -> highlights corresponding transcript segment.
  - **Web / DOCX / Markdown / Note:** Opens rendered extracted Markdown viewer -> scrolls to DOM anchor `data-chunk-code="S1-C4"` and pulses highlight for `2.5s`.

## 4. Mandatory Safe Markdown Rendering (`apps/web/components/safe-markdown.tsx`)

To prevent OWASP LLM10 Markdown image data exfiltration and XSS:
- Use `react-markdown` + `remark-gfm` + `rehype-sanitize`.
- Override `components.img = () => null` (strictly disallow external images in AI chat responses).
- Override `components.a`:
  - If `href?.startsWith("#cite-")`: render `<CitationBadge />` button.
  - Else allow only `https:` or `mailto:` with `rel="noopener noreferrer nofollow"` and `target="_blank"`; render plain text for any other scheme (`javascript:`, `data:`).
