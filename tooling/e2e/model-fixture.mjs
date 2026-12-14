import { URL } from "node:url";

const request = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(input instanceof globalThis.Request ? input.url : input);
  if (url.href === "https://classifier.example.test/sanitize")
    return globalThis.Response.json({
      sanitizationResult: {
        invocationResult: "SUCCESS",
        filterMatchState: "NO_MATCH_FOUND",
      },
    });
  if (url.hostname !== "generativelanguage.googleapis.com")
    return request(input, init);
  if (!url.pathname.endsWith(":streamGenerateContent"))
    throw new Error("Unexpected fixture model request.");
  const body = typeof init?.body === "string" ? init.body : "";
  const sources = body.slice(body.lastIndexOf("<sources>"));
  const citation = /\[(S\d+-C\d+)\]/u.exec(sources)?.[1];
  const text = citation
    ? `The coastal survey measured 47 stations [${citation}].`
    : "The selected sources contain no evidence.";
  const part = {
    candidates: [
      {
        index: 0,
        content: { parts: [{ text }], role: "model" },
        finishReason: "STOP",
      },
    ],
    usageMetadata: {
      promptTokenCount: 101,
      candidatesTokenCount: 14,
      totalTokenCount: 115,
    },
  };
  return new globalThis.Response(`data: ${JSON.stringify(part)}\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
};
