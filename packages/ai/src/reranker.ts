import { AppError } from "@repo/shared/errors";
import { z } from "zod";

type RerankProvider = "cohere" | "bge";
const ranking = z.array(z.object({ index: z.number().int().nonnegative() }));
const cohereRanking = z.object({ results: ranking });

export async function rerankChunks(
  config: { provider: RerankProvider; id: string; key?: string; url?: string },
  query: string,
  documents: readonly string[],
  signal: AbortSignal,
  request: typeof fetch = fetch,
) {
  const cohere = config.provider === "cohere";
  const endpoint = cohere ? "https://api.cohere.com/v2/rerank" : config.url;
  if (!endpoint || (cohere && !config.key))
    throw new AppError("PROVIDER_UNAVAILABLE", "Reranker is unavailable.", 503);

  const response = await request(endpoint, {
    method: "POST",
    headers: {
      "content-type": "application/json",
      ...(config.key ? { authorization: `Bearer ${config.key}` } : {}),
    },
    body: JSON.stringify(
      cohere
        ? { model: config.id, query, documents }
        : { query, texts: documents, truncate: true },
    ),
    redirect: "error",
    signal,
  });
  if (!response.ok) {
    throw new RerankerError(response.status);
  }
  const body: unknown = await response.json();
  const results = cohere
    ? cohereRanking.parse(body).results
    : ranking.parse(body);
  return results.map(({ index }) => index);
}

export class RerankerError extends Error {
  constructor(readonly statusCode: number) {
    super("Reranker request failed.");
  }
}
