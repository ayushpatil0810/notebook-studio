import {
  context,
  createContextKey,
  SpanStatusCode,
  trace,
  type Attributes,
  type Span,
} from "@opentelemetry/api";
import { BullMQOtel } from "bullmq-otel";
import type { Env } from "./env.js";

const tracer = trace.getTracer("notebook-studio");
const scopeKey = createContextKey("notebook-studio.scope");
type Scope = { tenantId: string; notebookId?: string };

export const queueTelemetry = new BullMQOtel({
  tracerName: "notebook-studio-queues",
});

export function withNotebookScope<T>(scope: Scope, operation: () => T) {
  return context.with(context.active().setValue(scopeKey, scope), operation);
}

export function activeTraceId() {
  return trace.getActiveSpan()?.spanContext().traceId;
}

export function inSpan<T>(name: string, operation: (span: Span) => Promise<T>) {
  return tracer.startActiveSpan(name, async (span) => {
    try {
      return await operation(span);
    } catch (error) {
      span.setStatus({ code: SpanStatusCode.ERROR });
      throw error;
    } finally {
      span.end();
    }
  });
}

export function guardrailEvent(rule: string, action: string) {
  trace.getActiveSpan()?.addEvent("notebook.guardrail", {
    "notebook.guardrail.rule": rule,
    "notebook.guardrail.action": action,
  });
}

type Generation = {
  provider: string;
  model: string;
  promptVersion: string;
  retrievalMode?: string;
};
type Usage = {
  inputTokens?: number | undefined;
  cachedInputTokens?: number | undefined;
  outputTokens?: number | undefined;
};

export type ModelPrices = Env["AI_MODEL_PRICES_PER_MILLION"];

export function startGeneration(
  name: string,
  model: Generation,
  prices: ModelPrices = {},
) {
  const scope = context.active().getValue(scopeKey) as Scope | undefined;
  const metadata = "langfuse.observation.metadata";
  const attributes: Attributes = {
    "langfuse.observation.type": "generation",
    "langfuse.observation.model.name": model.model,
    [`${metadata}.tenantId`]: scope?.tenantId,
    [`${metadata}.notebookId`]: scope?.notebookId,
    [`${metadata}.provider`]: model.provider,
    [`${metadata}.retrievalMode`]: model.retrievalMode,
    [`${metadata}.promptVersion`]: model.promptVersion,
  };
  const span = tracer.startSpan(name, { attributes });
  span.setAttribute(`${metadata}.traceId`, span.spanContext().traceId);
  return {
    run<T>(operation: () => T): T {
      return context.with(trace.setSpan(context.active(), span), operation);
    },
    finish(usage?: Usage, guardrails?: Record<string, number>) {
      if (guardrails) {
        span.setAttribute(
          `${metadata}.guardrailEvents`,
          JSON.stringify(guardrails),
        );
        span.setAttribute(
          "notebook.guardrail.strippedInvalidCitations",
          guardrails.invalid_citation ?? 0,
        );
      }
      if (usage) {
        const cached = usage.cachedInputTokens ?? 0;
        const input = Math.max(0, (usage.inputTokens ?? 0) - cached);
        const output = usage.outputTokens ?? 0;
        span.setAttributes({
          [`${metadata}.cachedInputTokens`]: cached,
          "langfuse.observation.usage_details": JSON.stringify({
            input,
            input_cached: cached,
            output,
            total: input + cached + output,
          }),
        });
        const rate = prices[`${model.provider}:${model.model}`];
        if (rate) {
          const total =
            (input * rate.input +
              cached * rate.cachedInput +
              output * rate.output) /
            1_000_000;
          span.setAttribute(`${metadata}.estimatedCostUsd`, total);
          span.setAttribute(
            "langfuse.observation.cost_details",
            JSON.stringify({ total }),
          );
        }
      } else {
        span.setStatus({ code: SpanStatusCode.ERROR });
      }
      span.end();
    },
  };
}

export async function inGeneration<T>(
  name: string,
  model: Generation,
  prices: ModelPrices,
  generate: () => Promise<{ result: T; usage: Usage }>,
  guardrails?: Record<string, number>,
) {
  const observation = startGeneration(name, model, prices);
  try {
    const { result, usage } = await observation.run(generate);
    observation.finish(usage, guardrails);
    return result;
  } catch (error) {
    observation.finish(undefined, guardrails);
    throw error;
  }
}
