import type { Env } from "@repo/shared/env";
import { AppError } from "@repo/shared/errors";
import { type DefaultTreeAdapterTypes, parseFragment } from "parse5";
import { z } from "zod";

const invisible =
  /\u034f|[\u00ad\u061c\u180e\u200b-\u200f\u202a-\u202e\u2060-\u206f\ufeff\u{e0000}-\u{e007f}]/gu;
const invisibleEntity =
  /&#(?:x([\da-f]{1,6})|(\d{1,7}));|&(?:ZeroWidthSpace|zwj|zwnj|lrm|rlm|NoBreak);/giu;
// eslint-disable-next-line no-control-regex
const nonSpacingControls = /[\u0000-\u0008\u000e-\u001f\u007f]/gu;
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
  const children = (node: Child) =>
    "content" in node
      ? (node as DefaultTreeAdapterTypes.Template).content.childNodes
      : "childNodes" in node
        ? node.childNodes
        : [];
  const pending = [
    ...parseFragment(source, { sourceCodeLocationInfo: true }).childNodes,
  ];
  for (let node = pending.pop(); node; node = pending.pop()) {
    if (node.nodeName === "#comment") {
      if (node.sourceCodeLocation) removals.push(node.sourceCodeLocation);
      continue;
    }
    if (!("tagName" in node)) continue;
    const location = node.sourceCodeLocation;
    if (location && isHidden(node)) {
      let endOffset = Math.max(
        location.endOffset,
        location.startTag?.endOffset ?? 0,
      );
      if (!location.endTag) {
        // Unclosed raw-text elements can end before their last text node in parse5 locations.
        const subtree = [...children(node)];
        for (let child = subtree.pop(); child; child = subtree.pop()) {
          endOffset = Math.max(
            endOffset,
            child.sourceCodeLocation?.endOffset ?? 0,
          );
          for (const nested of children(child)) subtree.push(nested);
        }
      }
      removals.push({ startOffset: location.startOffset, endOffset });
      continue;
    }
    for (const child of children(node)) pending.push(child);
  }
  const visible: string[] = [];
  let offset = 0;
  for (const { startOffset, endOffset } of removals.sort(
    (a, b) => a.startOffset - b.startOffset,
  )) {
    if (startOffset >= offset)
      visible.push(source.slice(offset, startOffset), " ");
    offset = Math.max(offset, endOffset);
  }
  visible.push(source.slice(offset));
  return visible.join("");
}

export function scrubDocumentText(source: string) {
  const normalized = source
    .normalize("NFKC")
    .replace(invisible, "")
    .replace(nonSpacingControls, "")
    .replace(
      invisibleEntity,
      (entity, hex: string | undefined, decimal: string | undefined) => {
        if (!hex && !decimal) return "";
        const value = hex ? Number.parseInt(hex, 16) : Number(decimal);
        if (value > 0x10ffff) return entity;
        const code = String.fromCodePoint(value);
        return code.replace(invisible, "").replace(nonSpacingControls, "")
          ? entity
          : "";
      },
    )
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
type ScannerEnv = Pick<
  Env,
  | "GUARDRAIL_PROVIDER"
  | "GUARDRAIL_TIMEOUT_MS"
  | "LAKERA_API_KEY"
  | "AZURE_CONTENT_SAFETY_ENDPOINT"
  | "AZURE_CONTENT_SAFETY_KEY"
  | "NODE_ENV"
>;

export function createDocumentScanner(
  env: ScannerEnv,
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
  const flagged = new Set<number>();
  const batch: { segmentIndex: number; text: string }[] = [];
  async function flush() {
    if (!batch.length) return;
    const results = await scan(batch.map(({ text }) => text));
    if (results.length !== batch.length) {
      throw new AppError(
        "PROVIDER_UNAVAILABLE",
        "Document injection scan was incomplete.",
        503,
      );
    }
    for (const [index, window] of batch.entries()) {
      if (results[index]) flagged.add(window.segmentIndex);
    }
    batch.length = 0;
  }
  for (const [segmentIndex, { text }] of clean.entries()) {
    for (const [window] of text.matchAll(/[\s\S]{1,4000}/gu)) {
      if (flagged.has(segmentIndex)) break;
      batch.push({ segmentIndex, text: window });
      if (batch.length === 4) await flush();
    }
  }
  await flush();
  const flaggedCount = flagged.size;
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
      flagged.has(index)
        ? { ...segment, text: redacted, quarantined: true }
        : { ...segment, quarantined: false },
    ),
  };
}
