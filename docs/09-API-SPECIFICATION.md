# 09 — API Specification (REST & Streaming Contracts)

All endpoints live under `apps/web/app/api/**`, require a valid Better Auth session cookie or Bearer token, resolve `{ userId, tenantId }` from the authenticated session (NEVER from request body/headers), and execute DB calls inside `withTenant(tenantId, ...)`.

## 1. Standard Error Envelope & Headers

Every error returns JSON:

```json
{
  "error": {
    "code": "QUOTA_EXCEEDED",
    "message": "Monthly token quota reached for your workspace.",
    "requestId": "req_01J...",
    "details": { "limit": 2000000, "used": 2000412 }
  }
}
```

Every response includes: `X-Request-Id`, `X-RateLimit-Limit`, `X-RateLimit-Remaining`, `X-RateLimit-Reset`.

## 2. Endpoints

### Notebooks
| Method & Path | Request Body (Zod) | Response |
|---|---|---|
| `GET /api/notebooks` | — | `{ notebooks: NotebookSummary[] }` |
| `POST /api/notebooks` | `{ title: string (1..120), description?: string }` | `201 { notebook }` |
| `GET /api/notebooks/:id` | — | `{ notebook, sources, artifacts }` |
| `PATCH /api/notebooks/:id` | `{ title?, description? }` | `{ notebook }` |
| `DELETE /api/notebooks/:id` | — | `204` (cascades DB rows + enqueues R2 object purge) |

### Sources & Ingestion
| Method & Path | Request Body (Zod) | Response |
|---|---|---|
| `POST /api/notebooks/:id/sources/presign` | `{ filename, byteSize, type: "pdf"|"docx"|"audio"|"markdown" }` | `201 { sourceId, uploadUrl, expiresAt }` |
| `POST /api/notebooks/:id/sources/:sourceId/commit` | `{}` | `202 { sourceId, status: "queued" }` |
| `POST /api/notebooks/:id/sources/url` | `{ url: string (https), type: "url"|"youtube", title?: string }` | `202 { sourceId, status: "queued" }` |
| `POST /api/notebooks/:id/sources/text` | `{ title: string, content: string (1..500000) }` | `202 { sourceId, status: "queued" }` |
| `DELETE /api/notebooks/:id/sources/:sourceId` | — | `204` (deletes chunks, invalidates context cache, deletes R2 object) |
| `GET /api/notebooks/:id/sources/:sourceId/file-url` | — | `{ url: string, expiresAt }` (5-min signed R2 GET URL) |
| `GET /api/notebooks/:id/sources/:sourceId/chunks` | `?page=1` | `{ chunks: SourceChunkPublic[] }` |

### Grounded Chat (Vercel AI SDK UI Message Stream)
- **`POST /api/notebooks/:id/chat`**
  - Rate limit: `20 req / min` per user (Redis sliding window).
  - Body:
    ```ts
    const ChatRequestSchema = z.object({
      messages: z.array(z.object({ role: z.enum(["user", "assistant"]), content: z.string().min(1).max(8000) })).min(1).max(40),
      activeSourceIds: z.array(z.string().uuid()).min(1).max(300),
      strictGrounding: z.boolean().default(true),
    });
    ```
  - Response: `text/event-stream` (Vercel AI SDK `createUIMessageStreamResponse`) emitting:
    - Text delta chunks containing verified `[S#-C#]` markers.
    - Custom data event `data-citation-map` mapping `chunkCode -> CitationRecord`.
    - Custom data event `data-retrieval-meta` `{ mode: "context_cache" | "hybrid_rag", cachedTokens, latencyMs }`.
- **`GET /api/notebooks/:id/messages`**: Returns paginated chat history with persisted `citations[]`.

### Studio Artifacts & Audio Overviews
| Method & Path | Request Body (Zod) | Response |
|---|---|---|
| `POST /api/notebooks/:id/artifacts` | `{ type, activeSourceIds: uuid[], title?, options?: { length?: "short"|"standard"|"deep", focusPrompt?: string } }` | `202 { artifact }` (or `201` synchronous for `type: "note"`) |
| `PATCH /api/notebooks/:id/artifacts/:artifactId` | `{ title?, payload? }` (Notes only) | `{ artifact }` |
| `POST /api/notebooks/:id/artifacts/:artifactId/promote` | `{}` | `202 { sourceId, status: "queued" }` (Convert Note -> Source) |
| `GET /api/notebooks/:id/artifacts/:artifactId/audio-url` | — | `{ url: string, expiresAt }` (15-min signed R2 GET URL supporting Range requests) |
| `DELETE /api/notebooks/:id/artifacts/:artifactId` | — | `204` |

### Realtime Status Stream (SSE)
- **`GET /api/notebooks/:id/events`**
  - Subscribes to Redis channel `notebook:${notebookId}:events` (after verifying tenant ownership).
  - Streams JSON SSE events: `source.updated`, `artifact.updated`, plus `: heartbeat` every 20 seconds.
