import type { LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { AppError } from "@repo/shared/errors";
import type { LanguageModelMiddleware } from "ai";
import { containsSecret, createStreamSanitizer } from "./stream-sanitizer.js";

export { createInputClassifier } from "./input-classifier.js";
export { findSafeFlushBoundary } from "./stream-sanitizer.js";

export interface GuardrailTelemetryEvent {
  stage: "input" | "stream";
  action: "allow" | "block" | "redact" | "strip_citation";
  rule: string;
  latencyMs?: number;
}

export type InputClassifier = (
  text: string,
  signal: AbortSignal,
) => Promise<{ flagged: boolean }>;
export interface InputGuardrailContext {
  failureMode: "fail_closed" | "fail_open_deterministic";
  classifierTimeoutMs?: number;
  onEvent(event: GuardrailTelemetryEvent): void;
}

export function createInputGuardrail(
  ctx: InputGuardrailContext,
  classifier: InputClassifier,
) {
  const checked = new Map<string, Promise<void>>();

  async function check(text: string) {
    if (containsSecret(text)) {
      ctx.onEvent({
        stage: "input",
        action: "block",
        rule: "input_secret_detected",
      });
      throw new AppError(
        "GUARDRAIL_BLOCKED",
        "Your message appears to contain a sensitive credential.",
        400,
      );
    }
    const startedAt = performance.now();
    const latency = () => Math.round(performance.now() - startedAt);
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let flagged: boolean;
    try {
      const verdict = await Promise.race([
        classifier(text, abort.signal),
        new Promise<never>((_, reject) => {
          timer = setTimeout(
            () => {
              const error = new DOMException(
                "Input classifier timed out.",
                "TimeoutError",
              );
              abort.abort(error);
              reject(error);
            },
            Math.min(ctx.classifierTimeoutMs ?? 800, 800),
          );
        }),
      ]);
      flagged = verdict.flagged;
    } catch {
      const closed = ctx.failureMode === "fail_closed";
      ctx.onEvent({
        stage: "input",
        action: closed ? "block" : "allow",
        rule: "classifier_unavailable",
        latencyMs: latency(),
      });
      if (closed)
        throw new AppError(
          "PROVIDER_UNAVAILABLE",
          "Safety screening service is unavailable.",
          503,
        );
      return;
    } finally {
      clearTimeout(timer);
    }
    ctx.onEvent({
      stage: "input",
      action: flagged ? "block" : "allow",
      rule: flagged ? "classifier_policy" : "classifier_pass",
      latencyMs: latency(),
    });
    if (flagged)
      throw new AppError(
        "GUARDRAIL_BLOCKED",
        "This request cannot be processed under safety and grounding policies.",
        400,
      );
  }

  return (text: string) => {
    let result = checked.get(text);
    if (!result) {
      result = check(text);
      checked.set(text, result);
    }
    return result;
  };
}

export interface GuardrailContext {
  allowedChunkIds: ReadonlySet<string>;
  usedCitationCodes: Set<string>;
  checkInput(text: string): Promise<void>;
  onEvent(event: GuardrailTelemetryEvent): void;
}

export function createNotebookGuardrailMiddleware(
  ctx: GuardrailContext,
): LanguageModelMiddleware {
  return {
    specificationVersion: "v4",
    async transformParams({ params }) {
      const latest = params.prompt.findLast(({ role }) => role === "user");
      if (!latest || latest.role !== "user")
        throw new AppError(
          "VALIDATION_ERROR",
          "A user message is required.",
          400,
        );
      await ctx.checkInput(
        latest.content
          .flatMap((part) => (part.type === "text" ? [part.text] : []))
          .join(""),
      );
      return params;
    },
    async wrapStream({ doStream }) {
      const result = await doStream();
      const sanitize = createStreamSanitizer({
        citation(code) {
          if (ctx.allowedChunkIds.has(code)) {
            ctx.usedCitationCodes.add(code);
            return true;
          }
          ctx.onEvent({
            stage: "stream",
            action: "strip_citation",
            rule: "invalid_citation",
          });
          return false;
        },
        redact(rule) {
          ctx.onEvent({ stage: "stream", action: "redact", rule });
        },
      });
      const id = "guarded-text";
      let active = false;
      let ended = false;
      function write(
        delta: string,
        controller: TransformStreamDefaultController<LanguageModelV4StreamPart>,
      ) {
        if (!delta) return;
        if (!active) {
          controller.enqueue({ type: "text-start", id });
          active = true;
        }
        controller.enqueue({ type: "text-delta", id, delta });
      }
      function finish(
        controller: TransformStreamDefaultController<LanguageModelV4StreamPart>,
      ) {
        if (ended) return;
        ended = true;
        write(sanitize("", true), controller);
        if (active) controller.enqueue({ type: "text-end", id });
      }

      const transform = new TransformStream<
        LanguageModelV4StreamPart,
        LanguageModelV4StreamPart
      >({
        transform(part, controller) {
          if (part.type === "text-delta" && !ended)
            write(sanitize(part.delta), controller);
          if (part.type === "finish") {
            finish(controller);
            controller.enqueue(part);
          }
          if (
            part.type === "stream-start" ||
            part.type === "response-metadata" ||
            part.type === "error"
          )
            controller.enqueue(part);
        },
        flush: finish,
      });
      return { ...result, stream: result.stream.pipeThrough(transform) };
    },
  };
}
