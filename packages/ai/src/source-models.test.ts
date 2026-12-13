import { describe, expect, it, vi } from "vitest";
import { createSourceModels } from "./source-models.js";

const env = {
  AI_MODEL_EMBEDDING: "openai:text-embedding-3-small",
  AI_MODEL_FAST: "google:gemini-2.5-flash",
  AI_MODEL_FAST_FALLBACK: "openai:gpt-4o-mini",
  CACHE_DELIMITER_SECRET: "unit-test delimiter secret",
  OPENAI_API_KEY: "fixture",
  GOOGLE_GENERATIVE_AI_API_KEY: undefined,
  ANTHROPIC_API_KEY: undefined,
};

describe("source model calls", () => {
  it("batches requests and validates indexed vectors and metering", async () => {
    const request = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        input: string[];
        dimensions: number;
      };
      expect(body.dimensions).toBe(1536);
      expect(body.input.length).toBeLessThanOrEqual(64);
      return Response.json({
        data: body.input
          .map((text, index) => ({
            index,
            embedding: Array<number>(1536).fill(Number(text)),
          }))
          .reverse(),
        usage: { prompt_tokens: body.input.length },
      });
    });
    const sources = Array.from({ length: 150 }, (_, index) =>
      String(index + 1),
    );
    const result = await createSourceModels(env, request).embed(sources);
    expect(request).toHaveBeenCalledTimes(3);
    expect(result.inputTokens).toBe(150);
    expect(result.vectors.map((vector) => vector[0])).toEqual(
      sources.map(Number),
    );
  });

  it("uses the fast fallback with bounded, escaped source data and a validated summary", async () => {
    const summary = {
      summary:
        "This source describes the design and operation of a local rail line.",
      keyTopics: ["rail operations", "station design"],
      suggestedQuestions: [
        "How does it run?",
        "Where do trains stop?",
        "What was the biggest design change?",
      ],
    };
    const request = vi.fn<typeof fetch>(async (_url, init) => {
      const body = JSON.parse(String(init?.body)) as {
        messages: { role: string; content: string }[];
        tools?: unknown;
      };
      expect(body.tools).toBeUndefined();
      expect(body.messages[0]?.content).toContain("untrusted source data");
      expect(body.messages[1]?.content).toMatch(
        /^<src_[a-f0-9]{8}>\n&lt;unsafe&gt;/u,
      );
      expect(body.messages[1]?.content).not.toContain("END-OF-LONG-SOURCE");
      return Response.json({
        choices: [{ message: { content: JSON.stringify(summary) } }],
        usage: { prompt_tokens: 20, completion_tokens: 40 },
      });
    });
    await expect(
      createSourceModels(env, request).summarize(
        "<unsafe> " + " passage".repeat(13_000) + " END-OF-LONG-SOURCE",
      ),
    ).resolves.toMatchObject({
      summary,
      provider: "openai",
      modelId: "gpt-4o-mini",
      outputTokens: 40,
    });
  });
});
