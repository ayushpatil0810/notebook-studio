import type { LanguageModelV4StreamPart } from "@ai-sdk/provider";
import { simulateReadableStream, wrapLanguageModel } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import { expect, it, vi } from "vitest";
import {
  createInputGuardrail,
  createNotebookGuardrailMiddleware,
  findSafeFlushBoundary,
} from "./guardrails.js";

const credential = "sk-" + "abcdefgh1234567890".repeat(2);

async function streamChunks(chunks: string[]) {
  const usedCitationCodes = new Set<string>();
  const events = vi.fn();
  const underlying = new MockLanguageModelV4({
    doStream: async () => ({
      stream: simulateReadableStream<LanguageModelV4StreamPart>({
        chunks: chunks.map((delta) => ({
          type: "text-delta",
          id: "mock",
          delta,
        })),
        initialDelayInMs: null,
        chunkDelayInMs: null,
      }),
    }),
  });
  const model = wrapLanguageModel({
    model: underlying,
    middleware: createNotebookGuardrailMiddleware({
      allowedChunkIds: new Set(["S1-C4", "S3-C2"]),
      usedCitationCodes,
      checkInput: async () => {},
      onEvent: events,
    }),
  });
  const { stream } = await model.doStream({
    prompt: [{ role: "user", content: [{ type: "text", text: "Question" }] }],
  });
  const parts = [];
  for await (const part of stream) parts.push(part);
  return {
    parts,
    events,
    usedCitationCodes,
    text: parts
      .flatMap((part) => (part.type === "text-delta" ? [part.delta] : []))
      .join(""),
  };
}

it("verifies citations and redacts unsafe rendering and secrets across every token boundary", async () => {
  const source = `Claim [S1-C4, S9-C9][S3-C2]. ![chart](https://example.test/private(a)) [reference](data:text/plain,example) ${credential} Done`;
  const expected =
    "Claim [S1-C4][S3-C2]. [external image blocked] reference [REDACTED] Done";
  for (let boundary = 0; boundary <= source.length; boundary++) {
    const result = await streamChunks([
      source.slice(0, boundary),
      source.slice(boundary),
    ]);
    expect(result.text, `split at ${boundary}`).toBe(expected);
    expect([...result.usedCitationCodes]).toEqual(["S1-C4", "S3-C2"]);
    expect(result.parts.at(0)?.type).toBe("text-start");
    expect(result.parts.at(-1)?.type).toBe("text-end");
  }
  expect((await streamChunks([...source])).text).toBe(expected);
});

it("buffers partial markers and strips incomplete destinations at EOF", async () => {
  expect(findSafeFlushBoundary("claim [S1-C")).toBe(6);
  expect(findSafeFlushBoundary("claim ![image]")).toBe(6);
  expect(findSafeFlushBoundary("claim ![image](https://example.test")).toBe(6);
  const result = await streamChunks([
    "First !",
    "[image][r]",
    "\n[r]: https://example.test/a\n",
    "<img src='https://example.test/b'>",
    " Last ![a](https://example.test/c",
  ]);
  expect(result.text).toContain("First [external image blocked]");
  expect(result.text).toContain("Last [external image blocked]");
  expect(result.text).not.toContain("example.test");
});

it("keeps legitimate Markdown links and redacts a credential split after punctuation", async () => {
  const result = await streamChunks([
    "[documentation](https://example.test/help) prefix.sk",
    `-${credential.slice(3)}.`,
  ]);
  expect(result.text).toBe(
    "[documentation](https://example.test/help) prefix.[REDACTED].",
  );
});

it("blocks deterministic input before invoking the classifier, and memoizes successful preflight", async () => {
  const classifier = vi.fn(async () => ({ flagged: false }));
  const check = createInputGuardrail(
    { failureMode: "fail_closed", onEvent: vi.fn() },
    classifier,
  );
  await expect(check(`Check ${credential}`)).rejects.toMatchObject({
    code: "GUARDRAIL_BLOCKED",
  });
  expect(classifier).not.toHaveBeenCalled();
  await check("normal question");
  await check("normal question");
  expect(classifier).toHaveBeenCalledOnce();
});

it.each(["fail_closed", "fail_open_deterministic"] as const)(
  "enforces classifier timeout under %s",
  async (failureMode) => {
    const onEvent = vi.fn();
    const hanging = vi.fn(() => new Promise<{ flagged: boolean }>(() => {}));
    const check = createInputGuardrail(
      { failureMode, classifierTimeoutMs: 2, onEvent },
      hanging,
    );
    if (failureMode === "fail_closed")
      await expect(check("normal question")).rejects.toMatchObject({
        code: "PROVIDER_UNAVAILABLE",
      });
    else await expect(check("normal question")).resolves.toBeUndefined();
    expect(onEvent).toHaveBeenCalledWith(
      expect.objectContaining({ rule: "classifier_unavailable" }),
    );
  },
);

it("blocks flagged prompts even when deterministic fallback is enabled", async () => {
  const check = createInputGuardrail(
    { failureMode: "fail_open_deterministic", onEvent: vi.fn() },
    async () => ({ flagged: true }),
  );
  await expect(check("flagged question")).rejects.toMatchObject({
    code: "GUARDRAIL_BLOCKED",
  });
});
