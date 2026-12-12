# 02 — Tech Stack & Engineering Conventions (2026 Baseline)

## 1. Exact Dependency Matrix

All packages target **Node.js 22 LTS** and **TypeScript 5.8+** managed with **pnpm 10+** and **Turborepo 2.x**.

| Layer | Package / Tool | Version / Spec | Role |
|---|---|---|---|
| **Monorepo** | `turbo` + `pnpm` workspaces | `turbo@^2.5`, `pnpm@10.x` | Parallel builds, remote cache, strict dependency isolation |
| **Web Framework** | `next` + `react` | `next@^16.5.0`, `react@^19.3.0` | App Router, Turbopack, Server Components, streaming Route Handlers |
| **Styling & UI** | `tailwindcss` + `shadcn/ui` + `lucide-react` | `tailwindcss@^4.1` | 3-pane responsive workspace, accessible Radix primitives |
| **PDF & Graphs** | `pdfjs-dist` + `@xyflow/react` + `wavesurfer.js` | latest stable | PDF bounding-box highlighting, interactive Mind Maps, Audio Overview waveform |
| **Safe Markdown** | `react-markdown` + `remark-gfm` + `rehype-sanitize` | latest stable | Renders chat & notes while blocking `<img>` exfiltration and unsafe links |
| **AI SDK** | `ai` + `@ai-sdk/google` + `@ai-sdk/anthropic` + `@ai-sdk/openai` | `ai@^7.1.0` | Unified streaming, `wrapLanguageModel`, structured outputs, timeouts/retries |
| **Direct Gemini SDK** | `@google/genai` | latest stable | Optional direct Files API & Gemini context cache management |
| **Database & ORM** | `drizzle-orm` + `drizzle-kit` + `postgres` (`postgres.js`) | `drizzle-orm@^0.44` | Type-safe SQL, native `pgvector` HNSW support, explicit RLS transactions |
| **Database Engine** | PostgreSQL 16+ with `pgvector` (`>=0.8`) | PG 16 / 17 | Transactional relational store + HNSW vectors + GIN `tsvector` + RLS |
| **Queues & Cache** | `bullmq` + `ioredis` (or `@upstash/redis` for edge rate-limiting) | `bullmq@^5.x` | Durable background queues, retries, DLQ, rate limiting, SSE pub/sub |
| **Auth** | `better-auth` | `better-auth@^1.x` | Multi-tenant organizations, sessions, OAuth/SSO, Drizzle adapter |
| **Object Storage** | `@aws-sdk/client-s3` + `@aws-sdk/s3-request-presigner` | v3 | Cloudflare R2 / AWS S3 presigned uploads and signed playback URLs |
| **Validation** | `zod` | `zod@^3.24` (or `^4.x` consistent across workspace) | Runtime schemas for API, env vars, worker jobs, and LLM structured outputs |
| **Media** | `fluent-ffmpeg` + `ffmpeg` binary (worker Docker image) | FFmpeg 7.x | Audio stitching, silence padding, EBU R128 loudness normalization (`loudnorm`) |
| **Observability** | `@opentelemetry/sdk-node` + `langfuse` + `pino` | latest stable | Structured JSON logs, distributed traces, LLM cost & eval telemetry |
| **Testing & Evals** | `vitest` + `@playwright/test` + `promptfoo` | latest stable | Unit/RLS tests, E2E browser flows, CI security red-teaming |

## 2. TypeScript Configuration (`tsconfig.base.json`)

Every package extends a single strict root config:

```json
{
  "compilerOptions": {
    "target": "ES2023",
    "lib": ["ES2023"],
    "module": "ESNext",
    "moduleResolution": "Bundler",
    "strict": true,
    "noUncheckedIndexedAccess": true,
    "exactOptionalPropertyTypes": true,
    "noImplicitOverride": true,
    "noFallthroughCasesInSwitch": true,
    "forceConsistentCasingInFileNames": true,
    "skipLibCheck": true,
    "isolatedModules": true,
    "verbatimModuleSyntax": true
  }
}
```

## 3. Workspace Package Boundaries (Enforced by ESLint)

- `packages/shared`: Zero runtime dependency on `db`, `ai`, or Next.js. Pure TypeScript types, Zod schemas, citation regex/parser, error classes, and env schema.
- `packages/security`: Depends only on `packages/shared`. Pure security utilities (magic bytes, Unicode/HTML sanitizer, SSRF IP validator, ClamAV client).
- `packages/db`: Depends on `packages/shared`. Exports `db`, `withTenant()`, Drizzle schema tables, and repository/search functions.
- `packages/ai`: Depends on `packages/shared`, `packages/security`, and `packages/db` (types/interfaces). Exports context router, model registry, guardrail middleware, and prompt builders.
- `apps/web` & `apps/worker`: Consume workspace packages; NEVER cross-import between `apps/web` and `apps/worker`.

## 4. Standard Error & Logging Conventions

### Typed Error Hierarchy (`packages/shared/src/errors.ts`)

```ts
export type ErrorCode =
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "NOT_FOUND"
  | "VALIDATION_ERROR"
  | "QUOTA_EXCEEDED"
  | "RATE_LIMITED"
  | "GUARDRAIL_BLOCKED"
  | "SSRF_BLOCKED"
  | "MALWARE_DETECTED"
  | "PROVIDER_UNAVAILABLE"
  | "INTERNAL_ERROR";

export class AppError extends Error {
  constructor(
    public readonly code: ErrorCode,
    message: string,
    public readonly statusCode: number = 500,
    public readonly details?: Record<string, unknown>
  ) {
    super(message);
    this.name = "AppError";
  }
}
```

### Structured Logging Rules (`pino`)
- Always attach `{ requestId, tenantId, userId, notebookId }` via child logger.
- Configure `pino` redaction paths: `["req.headers.authorization", "req.headers.cookie", "*.apiKey", "*.password", "*.token"]`.
- Never log raw `extractedMarkdown` or raw user chat prompts in production info logs; log `charLength`, `tokenCount`, and SHA-256 fingerprint instead.
