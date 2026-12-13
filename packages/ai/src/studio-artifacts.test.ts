import { MockLanguageModelV4 } from "ai/test";
import { expect, it, vi } from "vitest";
import type { RoutedContext } from "./context-router.js";
import type { createModelRegistry } from "./models.js";
import { createStudioModels, studioInstructions } from "./studio-artifacts.js";

const context: RoutedContext = {
  mode: "context_cache",
  systemPrefix: "<src_test>Evidence</src_test>",
  volatileUserBlock: "",
  allowedChunkIds: new Set(["S1-C1"]),
  citationLookup: new Map(),
  cacheFingerprint: "fingerprint",
};

function fixture(code: string) {
  const model = new MockLanguageModelV4({
    doGenerate: {
      content: [
        {
          type: "text",
          text: JSON.stringify({
            title: "Sample",
            items: [
              {
                question: "What changed?",
                answer:
                  "The total grew. ![chart](https://example.test/fixture)",
                refs: [code],
              },
            ],
          }),
        },
      ],
      finishReason: { unified: "stop", raw: "STOP" },
      usage: {
        inputTokens: { total: 30, noCache: 20, cacheRead: 10, cacheWrite: 0 },
        outputTokens: { total: 12, text: 12, reasoning: 0 },
      },
      warnings: [],
    },
  });
  const language: ReturnType<typeof createModelRegistry>["language"] = async (
    _tier,
    run,
  ) => run(model, { id: "studio-fixture", provider: "google" });
  const meter = vi.fn();
  const guard = { checkInput: vi.fn(async () => {}), onEvent: vi.fn() };
  return {
    studio: createStudioModels({ language }, "test-secret", guard, meter),
    guard,
    meter,
  };
}

it("guards generated JSON and meters its provider usage", async () => {
  const { studio, guard, meter } = fixture("S1-C1");
  const faq = await studio.artifact("faq", context, {
    focusPrompt: "Cover totals.",
  });
  expect(faq).toMatchObject({
    items: [
      { answer: "The total grew. [external image blocked]", refs: ["S1-C1"] },
    ],
  });
  expect(guard.checkInput).toHaveBeenCalledWith(
    expect.stringContaining("Cover totals."),
  );
  expect(meter).toHaveBeenCalledWith({
    provider: "google",
    model: "studio-fixture",
    inputTokens: 30,
    cachedInputTokens: 10,
    outputTokens: 12,
  });
});

it("rejects structured artifacts referencing an unselected chunk", async () => {
  const { studio } = fixture("S2-C7");
  await expect(studio.artifact("faq", context, {})).rejects.toMatchObject({
    code: "GUARDRAIL_BLOCKED",
  });
});

it("applies the requested length to written artifacts and spoken scripts", () => {
  expect(studioInstructions("faq", "src_fixture", "short")).toContain(
    "keep explanations brief",
  );
  expect(studioInstructions("study_guide", "src_fixture", "deep")).toContain(
    "explain important nuances",
  );
  expect(studioInstructions("audio_overview", "src_fixture", "deep")).toContain(
    "1800 words",
  );
});
