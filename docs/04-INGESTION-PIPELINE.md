# 04 — Hardened Multi-Format Ingestion Pipeline

## 1. Ingestion Security Gateways

### 1.1 Direct Quarantine File Upload
1. Browser calls `POST /api/notebooks/:id/sources/presign` with `{ filename, byteSize, declaredType }`.
2. API enforces limits:
   - PDF / DOCX / Markdown: `<= 50 MB`, max `500` pages.
   - Audio (`mp3`, `wav`, `m4a`, `ogg`): `<= 200 MB`, max `180` minutes.
3. API creates `sources` row (`status = 'pending_upload'`, allocates atomic `source_ordinal` via `UPDATE notebooks SET next_source_ordinal = next_source_ordinal + 1 RETURNING next_source_ordinal - 1`) and signs an R2 PUT URL to `quarantine/{tenantId}/{notebookId}/{sourceId}` with `ContentLength` condition and 10-minute TTL.
4. Client uploads straight to R2, then calls `POST /api/notebooks/:id/sources/:sourceId/commit`, which enqueues BullMQ job `ingest-source`.

### 1.2 Magic-Byte Validation & Malware Scanning (`packages/security`)
- Worker downloads stream from `quarantine/...`.
- Inspects leading magic bytes (`file-type` library): rejects mismatches (e.g., an executable renamed `.pdf`).
- Streams file to **ClamAV daemon (`clamd`)** over TCP/Unix socket (`clamscan` or `clamdjs`).
  - If infected: delete object immediately, update `sources.status = 'failed'`, `error_code = 'MALWARE_DETECTED'`, emit audit log, do not retry.
  - If clean: copy to `verified/{tenantId}/{notebookId}/{sourceId}` and delete quarantine object.

### 1.3 SSRF-Safe Web & YouTube Fetching
When users add a web URL or YouTube URL:
1. Validate URL scheme (`https:` only; block `http:` unless explicitly allowed in local dev, block `file:`, `ftp:`, `gopher:`, `data:`).
2. Route outbound fetch through **Smokescreen** (an HTTP/HTTPS egress proxy) OR enforce DNS resolution + IP pinning in `@repo/security/ssrf.ts`:
   - Resolve A/AAAA records via `dns.lookup`.
   - Block all private/reserved CIDRs: `127.0.0.0/8`, `10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `169.254.0.0/16` (AWS/GCP/Azure metadata), `0.0.0.0/8`, `::1`, `fc00::/7`, `fe80::/10`.
   - Disable automatic HTTP redirects (`redirect: 'manual'`); re-validate every `Location` hop (max 3 hops).
   - Cap response body at `15 MB` and timeout at `15s`.

## 2. Layout-Aware Parsers

Each parser outputs a normalized `ExtractedDocument` interface:

```ts
export interface ExtractedSegment {
  text: string;
  headingPath: string | null;
  pageNumber: number | null;
  startChar: number;
  endChar: number;
  timestampStart: number | null;
  timestampEnd: number | null;
  bbox: { x: number; y: number; w: number; h: number } | null;
}

export interface ExtractedDocument {
  title: string;
  markdown: string;
  pageCount: number | null;
  durationSeconds: number | null;
  segments: ExtractedSegment[];
}
```

| Source Type | Primary Extractor | Metadata Preserved |
|---|---|---|
| `pdf` | **Docling** (self-hosted container) or **LlamaParse** API | Markdown tables, headings, `pageNumber`, normalized `bbox` |
| `docx` | **Docling** or `mammoth` -> Markdown | Headings, lists, tables, section offsets |
| `url` | **Firecrawl** (through SSRF-checked URL) or Mozilla Readability + Turndown | Clean article Markdown, canonical title; strips `<script>`, `<style>`, `display:none` |
| `youtube` | YouTube caption/transcript fetcher (fallback: audio download -> Deepgram) | Utterance `timestampStart` / `timestampEnd` in seconds |
| `audio` | **Deepgram Nova** (diarization + utterances enabled) | Speaker labels + `timestampStart` / `timestampEnd` |
| `markdown` / `note` | Direct UTF-8 parser | Heading hierarchy + character offsets |

## 3. Indirect Prompt Injection Sanitization (`packages/security/src/sanitizer.ts`)

Run on EVERY extracted segment before chunking or caching:

1. **Deterministic Text Scrubbing:**
   - Strip Unicode BiDi overrides (`\u202A-\u202E`, `\u2066-\u2069`), zero-width chars (`\u200B-\u200D`, `\uFEFF`), and Unicode Tag block (`\u{E0000}-\u{E007F}` used for invisible ASCII smuggling).
   - Strip HTML comments (`<!-- ... -->`) and raw `<script>`/`<style>`/`<iframe>` tags.
   - Normalize whitespace (`NFKC`).
2. **Document Prompt-Injection Classifier:**
   - Batch-scan segments via **Azure AI Content Safety Prompt Shields** (`documents[]` parameter) or **Lakera Guard**.
   - If a segment is flagged as a high-confidence indirect prompt injection:
     - Set `source_chunks.quarantined = true` for that chunk and `sources.injection_risk = 'high'`.
     - Replace quarantined span in `extracted_markdown` with `[REDACTED: suspected prompt injection removed during ingestion]`.
     - Record structured security event in OpenTelemetry/Langfuse (never halt legitimate pages in the same PDF unless >50% of chunks are malicious).

## 4. Structure-Aware Chunking & Atomic Indexing

1. **Chunking Strategy (`packages/ai/src/chunker.ts`):**
   - Split along Markdown heading boundaries (`#`, `##`, `###`) first, then paragraph boundaries (`\n\n`), preserving complete Markdown tables together when under `1,000` tokens.
   - Target `500–800` tokens per chunk with `~80` tokens (`~12%`) overlap.
   - Prefix each chunk's embedding input with `headingPath` so semantic search retains section context without polluting display offsets.
   - Assign deterministic `chunkCode = "S" + sourceOrdinal + "-C" + (chunkIndex + 1)`.
2. **Batch Embeddings:**
   - Call embedding model (`text-embedding-3-small` or `gemini-embedding-001`, normalized to `1536` dimensions) in batches of `64` chunks with concurrency `3` and exponential backoff.
3. **Atomic Commit:**
   - Inside `withTenant(tenantId, tx)`:
     - `DELETE FROM source_chunks WHERE source_id = $sourceId` (idempotency on retries).
     - Bulk `INSERT INTO source_chunks`.
     - `UPDATE sources SET status = 'ready', token_count = $tokens, content_hash = $sha256, extracted_markdown = $md`.
     - Recompute `notebooks.total_tokens = (SELECT COALESCE(SUM(token_count), 0) FROM sources WHERE notebook_id = $nbId AND status = 'ready')`.
     - Delete stale rows in `context_caches` for this `notebookId`.
4. **Auto Source Digest (Non-blocking):**
   - Call fast-tier model (`gemini-2.5-flash` / `claude-haiku` / `gpt-4o-mini`) on the first `12k` tokens to populate `sources.summary` and `sources.suggested_questions`.
   - Emit Redis Pub/Sub event `notebook:{notebookId}:events` -> `{ type: "source.updated", sourceId, status: "ready" }`.
