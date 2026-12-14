import {
  InMemorySpanExporter,
  SimpleSpanProcessor,
  TracerProvider,
} from "@opentelemetry/sdk-trace";
import { expect, test } from "vitest";
import { redactSpan } from "./telemetry-node.js";

test("export keeps operational metadata and removes raw instrumentation data", async () => {
  const exporter = new InMemorySpanExporter();
  const provider = new TracerProvider({
    spanProcessors: [new SimpleSpanProcessor({ exporter })],
  });
  try {
    const span = provider
      .getTracer("external-http")
      .startSpan("/private/path", {
        attributes: {
          "url.full": "https://example.test/private/path",
          "http.response.status_code": 500,
          "gen_ai.prompt": "private source",
          "db.statement": "private SQL",
        },
      });
    span.setStatus({ code: 2, message: "private error" });
    span.addEvent("exception", { "exception.message": "private error" });
    span.addEvent("notebook.guardrail", {
      "notebook.guardrail.rule": "invalid_citation",
    });
    span.end();
    await provider.forceFlush();
    const original = exporter.getFinishedSpans()[0];
    expect(original).toBeDefined();
    if (!original) throw new Error("Span was not exported");
    const exported = redactSpan(original);
    expect(exported.name).toBe("http.request");
    expect(exported.attributes).toEqual({ "http.response.status_code": 500 });
    expect(exported.status).toEqual({ code: 2 });
    expect(exported.events.map(({ name }) => name)).toEqual([
      "notebook.guardrail",
    ]);
    expect(exported.spanContext()).toEqual(original.spanContext());
  } finally {
    await provider.shutdown();
  }
});
