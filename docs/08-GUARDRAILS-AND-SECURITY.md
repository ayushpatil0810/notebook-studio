# 08 — 4-Boundary Guardrails & Application Security Specification

## 1. Defense-in-Depth Philosophy

Because Notebook Studio feeds user-uploaded PDFs, third-party websites, and transcripts directly into an LLM context window, **Indirect Prompt Injection** and **Markdown Data Exfiltration** are primary threats alongside direct jailbreaks, SSRF, and cross-tenant leakage.

Guardrails run in **two layers** at each boundary:
1. **Deterministic Layer (`< 5ms`, zero token cost):** Regex secret/key detection, Unicode/HTML scrubbing, citation ID verification, Markdown image stripping, magic-byte & CIDR blocking.
2. **Semantic / Classifier Layer (`80–800ms`):** Hosted safety & prompt-injection APIs (Azure Prompt Shields, Lakera Guard, Google Cloud Model Armor, OpenAI Moderation) + async LLM faithfulness verifiers.

## 2. Boundary Matrix

| Boundary | Threats Mitigated | Deterministic Controls | Classifier / Semantic Controls | Enforcement |
|---|---|---|---|---|
| **B1: Ingestion Worker** | Malware, SSRF, hidden PDF/HTML prompt injections, zip/page bombs | Magic bytes, 50MB/500p cap, Smokescreen/CIDR IP block, Unicode Tag/BiDi strip, HTML comment strip | ClamAV virus scan + Azure Prompt Shields (`documents[]`) or Lakera Guard | Reject malware; quarantine injected chunks (`quarantined = true`) & redact from `extracted_markdown` |
| **B2: Chat Input** | Direct jailbreaks, system-prompt extraction, leaked API keys/PII, abuse | Regex secret scanner (`sk-`, `AKIA`, `ghp_`, JWTs), max prompt length (`8,000` chars), Redis rate limits | Lakera Guard / Google Model Armor / OpenAI Moderation (`800ms` timeout) | Return `400 GUARDRAIL_BLOCKED` before invoking retrieval or LLM |
| **B3: Streaming Output** | Hallucinated citations, Markdown image exfiltration, leaked secrets/PII, toxic output | Live `TransformStream` verifying `[S#-C#]` vs `allowedChunkIds`, stripping `![...](http...)`, redacting secret regexes | Optional post-turn contextual grounding check (Bedrock Guardrails or fast judge) | Strip invalid citations & exfil URLs live; replace severe violations with safe fallback |
| **B4: Studio Artifacts** | Hallucinated podcast claims, malformed Mind Map JSON, runaway TTS spend | Strict Zod schema validation before DB write or TTS call | Pre-TTS Faithfulness Verifier (`score >= 0.90`) | Auto-rewrite flagged turns once before synthesizing audio |

## 3. Vercel AI SDK Middleware Implementation (`packages/ai/src/middleware/guardrails.ts`)

```ts
import { wrapLanguageModel, type LanguageModelMiddleware } from "ai";
import { AppError } from "@repo/shared/errors";

export interface GuardrailContext {
  tenantId: string;
  notebookId: string;
  allowedChunkIds: Set<string>;
  failureMode: "fail_closed" | "fail_open_deterministic";
  onEvent: (event: GuardrailTelemetryEvent) => void;
}

export interface GuardrailTelemetryEvent {
  stage: "input" | "stream";
  action: "allow" | "block" | "redact" | "strip_citation";
  rule: string;
  latencyMs?: number;
}

const SECRET_RE = /\b(sk-[a-zA-Z0-9_-]{20,}|AKIA[0-9A-Z]{16}|ghp_[a-zA-Z0-9]{36}|AIza[0-9A-Za-z_-]{35})\b/g;
const EXFIL_IMG_RE = /!\[[^\]]*\]\((https?:\/\/[^)\s]+)\)/gi;
const DANGEROUS_URI_RE = /\[([^\]]+)\]\((javascript:|data:|vbscript:)[^)]*\)/gi;
const MULTI_CITE_RE = /\[((?:S\d+-C\d+\s*,\s*)+S\d+-C\d+)\]/g;
const SINGLE_CITE_RE = /\[(S\d+-C\d+)\]/g;

/**
 * Computes safe flush index so partial `[S1-C` or `![alt](https://...` tokens
 * are held in the buffer until complete, without harming streaming responsiveness.
 */
export function findSafeFlushBoundary(buf: string): number {
  const lastOpenBracket = buf.lastIndexOf("[");
  const lastCloseBracket = buf.lastIndexOf("]");
  const lastBang = buf.lastIndexOf("!");

  // Hold back if an unclosed markdown image or citation bracket is trailing
  if (lastOpenBracket > lastCloseBracket) {
    return Math.max(0, lastBang === lastOpenBracket - 1 ? lastBang : lastOpenBracket);
  }
  // Hold back if `](` started a URL that hasn't closed with `)`
  const linkStart = buf.lastIndexOf("](");
  if (linkStart !== -1 && buf.indexOf(")", linkStart) === -1) {
    const startBracket = buf.lastIndexOf("[", linkStart);
    if (startBracket !== -1) {
      return Math.max(0, buf[startBracket - 1] === "!" ? startBracket - 1 : startBracket);
    }
  }
  // Hold back solitary trailing `!`
  if (buf.endsWith("!")) return buf.length - 1;
  return buf.length;
}

export function sanitizeStreamSegment(
  raw: string,
  ctx: GuardrailContext
): string {
  let out = raw;

  // 1. Expand comma-grouped citations `[S1-C1, S1-C2]` -> `[S1-C1][S1-C2]`
  out = out.replace(MULTI_CITE_RE, (_m, inner: string) =>
    inner
      .split(",")
      .map((s) => `[${s.trim()}]`)
      .join("")
  );

  // 2. Strip fabricated citation IDs not in allowedChunkIds
  out = out.replace(SINGLE_CITE_RE, (full, code: string) => {
    if (ctx.allowedChunkIds.has(code)) return full;
    ctx.onEvent({ stage: "stream", action: "strip_citation", rule: `invalid_cite:${code}` });
    return "";
  });

  // 3. Block external Markdown image exfiltration
  out = out.replace(EXFIL_IMG_RE, () => {
    ctx.onEvent({ stage: "stream", action: "redact", rule: "markdown_image_exfil" });
    return "[external image blocked]";
  });

  // 4. Neutralize dangerous link protocols
  out = out.replace(DANGEROUS_URI_RE, (_m, label: string) => {
    ctx.onEvent({ stage: "stream", action: "redact", rule: "dangerous_uri" });
    return label;
  });

  // 5. Redact leaked secrets
  out = out.replace(SECRET_RE, () => {
    ctx.onEvent({ stage: "stream", action: "redact", rule: "secret_pattern" });
    return "[REDACTED]";
  });

  return out;
}

export function createNotebookGuardrailMiddleware(
  ctx: GuardrailContext,
  checkInputClassifier: (text: string) => Promise<{ flagged: boolean; category?: string }>
): LanguageModelMiddleware {
  return {
    transformParams: async ({ params }) => {
      const userText = extractLatestUserPromptText(params.prompt);
      if (SECRET_RE.test(userText)) {
        ctx.onEvent({ stage: "input", action: "block", rule: "input_secret_detected" });
        throw new AppError(
          "GUARDRAIL_BLOCKED",
          "Your message appears to contain a sensitive API key or credential and was blocked.",
          400
        );
      }

      const start = performance.now();
      try {
        const verdict = await checkInputClassifier(userText);
        const latencyMs = Math.round(performance.now() - start);
        if (verdict.flagged) {
          ctx.onEvent({
            stage: "input",
            action: "block",
            rule: `classifier:${verdict.category ?? "policy"}`,
            latencyMs,
          });
          throw new AppError(
            "GUARDRAIL_BLOCKED",
            "This request cannot be processed under safety and grounding policies.",
            400
          );
        }
        ctx.onEvent({ stage: "input", action: "allow", rule: "classifier_pass", latencyMs });
      } catch (err) {
        if (err instanceof AppError) throw err;
        if (ctx.failureMode === "fail_closed") {
          throw new AppError("PROVIDER_UNAVAILABLE", "Safety screening service unavailable.", 503);
        }
        // Fail-open to deterministic guardrails + alert
        ctx.onEvent({ stage: "input", action: "allow", rule: "classifier_timeout_fallback" });
      }
      return params;
    },

    wrapStream: async ({ doStream }) => {
      const { stream, ...rest } = await doStream();
      let buffer = "";

      const transform = new TransformStream({
        transform(chunk, controller) {
          if (chunk.type !== "text-delta") {
            controller.enqueue(chunk);
            return;
          }
          buffer += chunk.textDelta;
          const flushIdx = findSafeFlushBoundary(buffer);
          if (flushIdx === 0) return;

          const head = buffer.slice(0, flushIdx);
          buffer = buffer.slice(flushIdx);
          controller.enqueue({ ...chunk, textDelta: sanitizeStreamSegment(head, ctx) });
        },
        flush(controller) {
          if (buffer.length > 0) {
            controller.enqueue({
              type: "text-delta",
              textDelta: sanitizeStreamSegment(buffer, ctx),
            });
          }
        },
      });

      return { stream: stream.pipeThrough(transform), ...rest };
    },
  };
}
```

## 4. OWASP LLM Top 10 Compliance Checklist

- **LLM01 (Prompt Injection):** HMAC-derived XML source tags + ingestion sanitizer + Azure Prompt Shields / Lakera Guard + no side-effect tools attached to RAG calls.
- **LLM02 (Sensitive Information Disclosure):** PostgreSQL RLS + signed storage URLs + secret regex redactor + `pino` log redaction.
- **LLM05 (Improper Output Handling):** `react-markdown` + `rehype-sanitize` + disabled `<img>` + allowlisted URI schemes.
- **LLM06 (Excessive Agency):** Chat assistant is read-only over selected sources; Studio mutations require explicit user UI click.
- **LLM09 (Misinformation):** Mandatory `[S#-C#]` citation enforcement + live ID verification + Pre-TTS Faithfulness Gate + nightly RAGAS grounding evals.
- **LLM10 (Unbounded Consumption):** Presigned file size caps + page/duration caps + Redis sliding-window rate limits + `usage_ledger` monthly token & audio quotas.
