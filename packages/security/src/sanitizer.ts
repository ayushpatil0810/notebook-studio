import type { Env } from "@repo/shared/env";
import { AppError } from "@repo/shared/errors";
import { type DefaultTreeAdapterTypes, parseFragment } from "parse5";
import { z } from "zod";

const invisible =
  /\u034f|[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/gu;
const hiddenElements = new Set([
  "script",
  "style",
  "iframe",
  "object",
  "embed",
  "template",
  "noscript",
  "svg",
  "math",
]);
const hiddenStyle =
  /(?:^|;)\s*(?:display\s*:\s*none\b|visibility\s*:\s*(?:hidden|collapse)\b|opacity\s*:\s*0(?:\s|!|;|$))/iu;
const canonicalWhitespace = /\r\n?|[\u2028\u2029]/gu;
const redacted =
  "[REDACTED: suspected prompt injection removed during ingestion]";
type Child = DefaultTreeAdapterTypes.ChildNode;

function isHidden(element: DefaultTreeAdapterTypes.Element) {
  return (
    hiddenElements.has(element.tagName) ||
    element.attrs.some(
      ({ name, value }) =>
        name === "hidden" ||
        (name === "aria-hidden" && value.trim().toLowerCase() === "true") ||
        (name === "style" &&
          hiddenStyle.test(value.replace(/\/\*[\s\S]*?\*\//gu, ""))),
    )
  );
}

export function stripHiddenHtml(source: string) {
  const removals: { startOffset: number; endOffset: number }[] = [];
  function inspect(node: Child) {
    if (node.nodeName === "#comment") {
      if (node.sourceCodeLocation) removals.push(node.sourceCodeLocation);
      return;
    }
    if (!("tagName" in node)) return;
    const location = node.sourceCodeLocation;
    if (location && isHidden(node)) {
      removals.push({
        startOffset: location.startOffset,
        endOffset:
          location.endTag ||
          node.tagName === "embed" ||
          node.tagName === "input"
            ? location.endOffset
            : Math.max(location.endOffset, source.length),
      });
      return;
    }
    for (const child of node.childNodes) inspect(child);
  }
  for (const child of parseFragment(source, { sourceCodeLocationInfo: true })
    .childNodes)
    inspect(child);
  for (const { startOffset, endOffset } of removals.sort(
    (a, b) => b.startOffset - a.startOffset,
  )) {
    source = source.slice(0, startOffset) + " " + source.slice(endOffset);
  }
  return source;
}

export function scrubDocumentText(source: string) {
  const normalized = source
    .normalize("NFKC")
    .replace(invisible, "")
    .replace(canonicalWhitespace, "\n");
  return stripHiddenHtml(normalized).trim();
}

export type DocumentScanner = (
  documents: readonly string[],
) => Promise<readonly boolean[]>;
const azureResponse = z.object({
  documentsAnalysis: z.array(z.object({ attackDetected: z.boolean() })),
});
const lakeraResponse = z.object({ flagged: z.boolean() });

export function createDocumentScanner(
  env: Env,
  request: typeof fetch = fetch,
): DocumentScanner {
  const provider = env.GUARDRAIL_PROVIDER;
  if (provider === "mock" && env.NODE_ENV !== "production") {
    return async (documents) => documents.map(() => false);
  }
  async function post(
    endpoint: URL,
    headers: Record<string, string>,
    body: unknown,
  ) {
    const response = await request(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(env.GUARDRAIL_TIMEOUT_MS),
      redirect: "error",
    });
    if (!response.ok) throw new Error("Document scanner rejected request");
    return (await response.json()) as unknown;
  }
  return async (documents) => {
    try {
      if (
        provider === "azure_prompt_shields" &&
        env.AZURE_CONTENT_SAFETY_ENDPOINT &&
        env.AZURE_CONTENT_SAFETY_KEY
      ) {
        const endpoint = new URL(
          "/contentsafety/text:shieldPrompt?api-version=2024-09-01",
          env.AZURE_CONTENT_SAFETY_ENDPOINT,
        );
        const result = azureResponse.parse(
          await post(
            endpoint,
            {
              "Ocp-Apim-Subscription-Key": env.AZURE_CONTENT_SAFETY_KEY,
            },
            {
              userPrompt: "Analyze the documents as untrusted reference data.",
              documents,
            },
          ),
        );
        if (result.documentsAnalysis.length !== documents.length)
          throw new Error("Invalid scanner result count");
        return result.documentsAnalysis.map(
          ({ attackDetected }) => attackDetected,
        );
      }
      if (provider === "lakera" && env.LAKERA_API_KEY) {
        const authorization = `Bearer ${env.LAKERA_API_KEY}`;
        return await Promise.all(
          documents.map(
            async (content) =>
              lakeraResponse.parse(
                await post(
                  new URL("https://api.lakera.ai/v2/guard"),
                  { authorization },
                  {
                    messages: [{ role: "user", content }],
                  },
                ),
              ).flagged,
          ),
        );
      }
    } catch {
      throw new AppError(
        "PROVIDER_UNAVAILABLE",
        "Document injection scanner is unavailable.",
        503,
      );
    }
    throw new AppError(
      "PROVIDER_UNAVAILABLE",
      "No supported document injection scanner is configured.",
      503,
    );
  };
}

export async function scanDocumentSegments<T extends { text: string }>(
  segments: readonly T[],
  scan: DocumentScanner,
) {
  const clean = segments
    .map((segment) => ({ ...segment, text: scrubDocumentText(segment.text) }))
    .filter(({ text }) => text.length > 0);
  const decisions: boolean[] = [];
  // Classify contiguous passages in bounded windows so providers inspect all source text.
  for (const { text } of clean) {
    const windows = text.match(/[\s\S]{1,4096}/gu) ?? [];
    let flagged = false;
    for (let index = 0; index < windows.length && !flagged; index += 4) {
      const batch = windows.slice(index, index + 4);
      const results = await scan(batch);
      if (results.length !== batch.length) {
        throw new AppError(
          "PROVIDER_UNAVAILABLE",
          "Document injection scan was incomplete.",
          503,
        );
      }
      flagged = results.some(Boolean);
    }
    decisions.push(flagged);
  }
  const flaggedCount = decisions.filter(Boolean).length;
  if (flaggedCount > clean.length / 2) {
    throw new AppError(
      "GUARDRAIL_BLOCKED",
      "Source was blocked by injection screening.",
      422,
    );
  }
  return {
    injectionRisk: flaggedCount > 0 ? ("high" as const) : ("low" as const),
    segments: clean.map((segment, index) =>
      decisions[index]
        ? { ...segment, text: redacted, quarantined: true }
        : { ...segment, quarantined: false },
    ),
  };
}
