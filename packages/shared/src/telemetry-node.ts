import {
  ExportResultCode,
  W3CTraceContextPropagator,
} from "@opentelemetry/core";
import { OTLPTraceExporter } from "@opentelemetry/exporter-trace-otlp-http";
import { HttpInstrumentation } from "@opentelemetry/instrumentation-http";
import { IORedisInstrumentation } from "@opentelemetry/instrumentation-ioredis";
import { UndiciInstrumentation } from "@opentelemetry/instrumentation-undici";
import { resourceFromAttributes } from "@opentelemetry/resources";
import { NodeSDK } from "@opentelemetry/sdk-node";
import {
  AlwaysOnSampler,
  BatchSpanProcessor,
  type ReadableSpan,
  type SpanExporter,
} from "@opentelemetry/sdk-trace";
import type { Env } from "./env.js";

const safeAttributes = new Set([
  "http.request.method",
  "http.response.status_code",
  "http.method",
  "http.status_code",
  "db.system",
  "db.system.name",
  "notebook.api.operation",
  "notebook.api.status",
  "notebook.request_id",
  "notebook.guardrail.strippedInvalidCitations",
  "langfuse.observation.type",
  "langfuse.observation.model.name",
  "langfuse.observation.usage_details",
  "langfuse.observation.cost_details",
  ...[
    "tenantId",
    "notebookId",
    "provider",
    "retrievalMode",
    "promptVersion",
    "traceId",
    "guardrailEvents",
    "cachedInputTokens",
    "estimatedCostUsd",
  ].map((field) => `langfuse.observation.metadata.${field}`),
]);

export function redactSpan(span: ReadableSpan): ReadableSpan {
  const scope = span.instrumentationScope.name;
  const name =
    scope === "notebook-studio"
      ? span.name
      : scope === "notebook-studio-queues"
        ? "bullmq.job"
        : scope.endsWith("-ioredis")
          ? "redis.command"
          : "http.request";
  return {
    ...span,
    name,
    spanContext: () => span.spanContext(),
    attributes: Object.fromEntries(
      Object.entries(span.attributes).filter(([key]) =>
        safeAttributes.has(key),
      ),
    ),
    status: { code: span.status.code },
    links: [],
    events: span.events.filter(({ name }) => name === "notebook.guardrail"),
  };
}

function safeExporter(
  destination: string,
  url: string,
  headers?: Record<string, string>,
): SpanExporter {
  const exporter = new OTLPTraceExporter({ url, ...(headers && { headers }) });
  return {
    export(spans, done) {
      exporter.export(spans.map(redactSpan), (result) => {
        if (result.code !== ExportResultCode.SUCCESS)
          console.warn(
            JSON.stringify({ event: "telemetry.export_failed", destination }),
          );
        done({ code: result.code });
      });
    },
    shutdown: () => exporter.shutdown(),
  };
}

export function startTelemetry(service: string, env: Env) {
  const processors: BatchSpanProcessor[] = [];
  if (env.OTEL_EXPORTER_OTLP_ENDPOINT)
    processors.push(
      new BatchSpanProcessor({
        exporter: safeExporter(
          "collector",
          `${env.OTEL_EXPORTER_OTLP_ENDPOINT.replace(/\/$/u, "")}/v1/traces`,
        ),
      }),
    );
  if (env.LANGFUSE_PUBLIC_KEY && env.LANGFUSE_SECRET_KEY) {
    const auth = Buffer.from(
      `${env.LANGFUSE_PUBLIC_KEY}:${env.LANGFUSE_SECRET_KEY}`,
    ).toString("base64");
    processors.push(
      new BatchSpanProcessor({
        exporter: safeExporter(
          "langfuse",
          new URL("/api/public/otel/v1/traces", env.LANGFUSE_BASE_URL).href,
          {
            Authorization: `Basic ${auth}`,
            "x-langfuse-ingestion-version": "4",
          },
        ),
      }),
    );
  }
  if (!processors.length)
    return { shutdown: async () => {}, flush: async () => {} };
  const sdk = new NodeSDK({
    resource: resourceFromAttributes({
      "service.name": service,
      "deployment.environment.name": env.NODE_ENV,
    }),
    autoDetectResources: false,
    spanProcessors: processors,
    logRecordProcessors: [],
    metricReaders: [],
    sampler: new AlwaysOnSampler(),
    textMapPropagator: new W3CTraceContextPropagator(),
    instrumentations: [
      new HttpInstrumentation(),
      new IORedisInstrumentation(),
      new UndiciInstrumentation(),
    ],
  });
  sdk.start();
  return {
    shutdown: () => sdk.shutdown(),
    flush: async () => {
      await Promise.all(processors.map((processor) => processor.forceFlush()));
    },
  };
}
