import type { Env } from "@repo/shared/env";
import { z } from "zod";
import type { InputClassifier } from "./guardrails.js";

const lakeraVerdict = z.object({ flagged: z.boolean() });
const azureVerdict = z.object({
  userPromptAnalysis: z.object({ attackDetected: z.boolean() }),
});
const armorVerdict = z.object({
  sanitizationResult: z.object({
    invocationResult: z.literal("SUCCESS"),
    filterMatchState: z.enum(["MATCH_FOUND", "NO_MATCH_FOUND"]),
  }),
});

export function createInputClassifier(
  env: Pick<
    Env,
    | "NODE_ENV"
    | "GUARDRAIL_PROVIDER"
    | "LAKERA_API_KEY"
    | "AZURE_CONTENT_SAFETY_ENDPOINT"
    | "AZURE_CONTENT_SAFETY_KEY"
    | "MODEL_ARMOR_URL"
    | "MODEL_ARMOR_ACCESS_TOKEN"
  >,
  request: typeof fetch = fetch,
): InputClassifier {
  async function post(
    url: string | URL,
    headers: Record<string, string>,
    body: unknown,
    signal: AbortSignal,
  ) {
    const response = await request(url, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify(body),
      signal,
      redirect: "error",
    });
    if (!response.ok) throw new Error("Input classifier request failed.");
    return (await response.json()) as unknown;
  }

  return async (text, signal) => {
    if (env.GUARDRAIL_PROVIDER === "mock" && env.NODE_ENV !== "production")
      return { flagged: false };
    if (env.GUARDRAIL_PROVIDER === "lakera" && env.LAKERA_API_KEY) {
      return lakeraVerdict.parse(
        await post(
          "https://api.lakera.ai/v2/guard",
          {
            authorization: `Bearer ${env.LAKERA_API_KEY}`,
          },
          { messages: [{ role: "user", content: text }] },
          signal,
        ),
      );
    }
    if (
      env.GUARDRAIL_PROVIDER === "azure_prompt_shields" &&
      env.AZURE_CONTENT_SAFETY_ENDPOINT &&
      env.AZURE_CONTENT_SAFETY_KEY
    ) {
      const url = new URL(
        "/contentsafety/text:shieldPrompt?api-version=2024-09-01",
        env.AZURE_CONTENT_SAFETY_ENDPOINT,
      );
      const result = azureVerdict.parse(
        await post(
          url,
          {
            "Ocp-Apim-Subscription-Key": env.AZURE_CONTENT_SAFETY_KEY,
          },
          { userPrompt: text, documents: [] },
          signal,
        ),
      );
      return { flagged: result.userPromptAnalysis.attackDetected };
    }
    if (
      env.GUARDRAIL_PROVIDER === "model_armor" &&
      env.MODEL_ARMOR_URL &&
      env.MODEL_ARMOR_ACCESS_TOKEN
    ) {
      const result = armorVerdict.parse(
        await post(
          env.MODEL_ARMOR_URL,
          {
            authorization: `Bearer ${env.MODEL_ARMOR_ACCESS_TOKEN}`,
          },
          { userPromptData: { text } },
          signal,
        ),
      );
      return {
        flagged: result.sanitizationResult.filterMatchState === "MATCH_FOUND",
      };
    }
    throw new Error("Input classifier is unavailable.");
  };
}
