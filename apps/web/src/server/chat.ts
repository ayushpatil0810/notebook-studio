import { randomUUID } from "node:crypto";
import { groundedChatPromptVersion } from "@repo/ai/context-router";
import {
  createInputClassifier,
  createInputGuardrail,
  createNotebookGuardrailMiddleware,
  type GuardrailTelemetryEvent,
} from "@repo/ai/guardrails";
import { rewriteChatQuery, routeContext } from "@repo/ai/hybrid-context";
import {
  cacheOptions,
  createModelRegistry,
  createRedisProviderCircuit,
  modelCallOptions,
  type ModelIdentity,
} from "@repo/ai/models";
import { messagesRepo, usageRepo, withTenant } from "@repo/db";
import { AppError } from "@repo/shared/errors";
import { createGuardrailAlerts } from "@repo/shared/guardrail-alerts";
import {
  activeTraceId,
  guardrailEvent,
  startGeneration,
  withNotebookScope,
} from "@repo/shared/telemetry";
import type { CitationRecord } from "@repo/shared/types";
import {
  createUIMessageStream,
  createUIMessageStreamResponse,
  streamText,
  wrapLanguageModel,
  type LanguageModelUsage,
  type SystemModelMessage,
  type TextStreamPart,
  type ToolSet,
  type UIMessage,
} from "ai";
import { z } from "zod";
import type { ApiContext } from "./api";
import { chatRetrieval, loadChatSelection } from "./chat-data";
import { webEnv } from "./env";
import { monthlyUsage } from "./monthly-usage";
import { redisClient } from "./redis";

export const chatRequest = z
  .object({
    messages: z
      .array(
        z
          .object({
            role: z.enum(["user", "assistant"]),
            content: z.string().trim().min(1).max(8_000),
          })
          .strict(),
      )
      .min(1)
      .max(40)
      .refine((all) => all.at(-1)?.role === "user"),
    activeSourceIds: z
      .array(z.uuid())
      .min(1)
      .max(300)
      .transform((ids) => [...new Set(ids.map((id) => id.toLowerCase()))]),
    strictGrounding: z.boolean().default(true),
  })
  .strict();

type ChatMessage = UIMessage<
  never,
  {
    "citation-map": Record<string, CitationRecord>;
    "saved-message": { id: string };
    "retrieval-meta": {
      mode: "context_cache" | "hybrid_rag";
      cachedTokens: number;
      latencyMs: number;
    };
  }
>;

type Meter = Pick<
  Parameters<typeof usageRepo.record>[1],
  | "operation"
  | "provider"
  | "model"
  | "inputTokens"
  | "cachedInputTokens"
  | "outputTokens"
>;

function metered(identity: ModelIdentity, usage: LanguageModelUsage): Meter {
  return {
    operation: "chat",
    provider: identity.provider,
    model: identity.id,
    inputTokens: usage.inputTokens ?? 0,
    cachedInputTokens: usage.inputTokenDetails.cacheReadTokens ?? 0,
    outputTokens: usage.outputTokens ?? 0,
  };
}

const insufficientEvidence =
  "I couldn't find information about that in your selected sources.";

export function streamNotebookChat(
  session: ApiContext,
  notebookId: string,
  input: z.infer<typeof chatRequest>,
  signal: AbortSignal,
) {
  return withNotebookScope({ tenantId: session.tenantId, notebookId }, () =>
    streamChat(session, notebookId, input, signal),
  );
}

async function streamChat(
  session: ApiContext,
  notebookId: string,
  input: z.infer<typeof chatRequest>,
  signal: AbortSignal,
) {
  const { tenantId, userId, requestId, log } = session;
  const { activeSourceIds, strictGrounding } = input;
  const question = input.messages.at(-1)?.content;
  if (!question)
    throw new AppError("VALIDATION_ERROR", "A user message is required.", 400);
  const startedAt = performance.now();
  const env = webEnv();
  const threshold = env.LONG_CONTEXT_TOKEN_THRESHOLD;
  const alerts = createGuardrailAlerts({
    routingKey: env.GUARDRAIL_PAGERDUTY_ROUTING_KEY,
    redis: redisClient(),
    source: "notebook-web",
    warn: (rule) => log.warn({ rule }, "Guardrail alert delivery failed"),
  });
  const counts: Record<string, number> = {};
  const onEvent = (event: GuardrailTelemetryEvent) => {
    guardrailEvent(event.rule, event.action);
    void alerts.event(event);
    counts[event.rule] = (counts[event.rule] ?? 0) + 1;
    if (event.action === "block" || event.rule === "classifier_unavailable")
      log.warn(event, "Chat input guardrail");
  };
  const checkInput = createInputGuardrail(
    {
      failureMode: env.GUARDRAIL_FAILURE_MODE,
      classifierTimeoutMs: env.GUARDRAIL_TIMEOUT_MS,
      onEvent,
    },
    createInputClassifier(env),
  );

  await checkInput(question);
  const scope = { tenantId, notebookId, activeSourceIds };
  const selection = await loadChatSelection(scope, threshold);
  const retrieval = chatRetrieval(scope, selection.sources);
  const registry = createModelRegistry(
    env,
    createRedisProviderCircuit(redisClient()),
    () => {
      log.warn({ service: "redis" }, "Model circuit telemetry unavailable");
    },
  );
  const meters: Meter[] = [];
  const routed = await routeContext(
    {
      notebookId,
      sources: selection.sources,
      history: selection.history,
      delimiterSecret: env.CACHE_DELIMITER_SECRET,
      strictGrounding,
      question,
    },
    {
      ...retrieval,
      async allChunks() {
        return selection.chunks;
      },
      async rewrite(question, history) {
        const { query, identity, usage } = await rewriteChatQuery(
          registry,
          question,
          history,
          signal,
          env.AI_MODEL_PRICES_PER_MILLION,
        );
        meters.push(metered(identity, usage));
        return query;
      },
      async embed(query) {
        const result = await registry.embedding(query, signal);
        meters.push({
          operation: "embedding",
          provider: result.provider,
          model: result.id,
          inputTokens: result.inputTokens,
        });
        return result.vector;
      },
      async rerank(query, chunks, rerankSignal) {
        const ranks = await registry.rerank(
          query,
          chunks.map(({ content }) => content),
          rerankSignal,
        );
        const [provider, model] = env.AI_MODEL_RERANK.split(":");
        if (provider && model)
          meters.push({ operation: "rerank", provider, model });
        return ranks;
      },
      onRerankFallback() {
        log.warn({ notebookId }, "Chat reranker fell back to RRF");
      },
    },
    threshold,
    signal,
  );
  const retrievalLatency = Math.round(performance.now() - startedAt);

  const usedCitationCodes = new Set<string>();
  const middleware = createNotebookGuardrailMiddleware({
    allowedChunkIds: routed.allowedChunkIds,
    usedCitationCodes,
    checkInput,
    onEvent,
  });
  const prepared = routed.allowedChunkIds.size
    ? await registry.language(
        "flagship",
        async (model, identity) => {
          const observation = startGeneration(
            "llm.chat",
            {
              provider: identity.provider,
              model: identity.id,
              promptVersion: groundedChatPromptVersion,
              retrievalMode: routed.mode,
            },
            env.AI_MODEL_PRICES_PER_MILLION,
          );
          try {
            return await observation.run(async () => {
              const options = cacheOptions(routed, identity.provider);
              const system: SystemModelMessage = {
                role: "system",
                content: routed.systemPrefix,
                ...(options.prefixOptions
                  ? { providerOptions: options.prefixOptions }
                  : {}),
              };
              const response = streamText({
                ...modelCallOptions,
                model: wrapLanguageModel({ model, middleware }),
                instructions: system,
                messages: [
                  ...selection.history,
                  { role: "user", content: routed.volatileUserBlock },
                ],
                maxOutputTokens: 4096,
                abortSignal: signal,
                onError() {
                  log.warn(
                    { provider: identity.provider },
                    "Chat model stream interrupted",
                  );
                },
                ...(options.providerOptions
                  ? { providerOptions: options.providerOptions }
                  : {}),
              });
              const cursor = response.fullStream[Symbol.asyncIterator]();
              try {
                for (;;) {
                  const next = await cursor.next();
                  if (next.done)
                    throw new Error("Chat provider returned no completion.");
                  const part = next.value;
                  if (part.type === "error") throw part.error;
                  if (part.type === "abort")
                    throw new DOMException(
                      "Chat model stream stopped.",
                      "TimeoutError",
                    );
                  if (part.type === "text-delta" || part.type === "finish")
                    return { cursor, first: part, identity, observation };
                }
              } catch (error) {
                await cursor.return?.();
                throw error;
              }
            });
          } catch (error) {
            observation.finish(undefined, counts);
            throw error;
          }
        },
        signal,
        false,
      )
    : undefined;

  const stream = createUIMessageStream<ChatMessage>({
    onError() {
      log.error({ notebookId }, "Notebook chat stream failed");
      return "The chat response could not be completed.";
    },
    async execute({ writer }) {
      const id = randomUUID();
      let answer = "";
      let cachedTokens = 0;
      let textStarted = false;
      let finishReason: "stop" | "length" = "stop";
      function write(text: string) {
        if (!text) return;
        if (!textStarted) {
          writer.write({ type: "text-start", id });
          textStarted = true;
        }
        answer += text;
        writer.write({ type: "text-delta", id, delta: text });
      }

      writer.write({ type: "start" });
      if (prepared) {
        const { cursor, first, identity, observation } = prepared;
        let completedUsage: Meter | undefined;
        let part: TextStreamPart<ToolSet> = first;
        try {
          for (;;) {
            if (part.type === "text-delta") write(part.text);
            if (part.type === "error") throw part.error;
            if (part.type === "abort")
              throw new DOMException(
                "Chat model stream stopped.",
                "TimeoutError",
              );
            if (part.type === "finish") {
              if (part.finishReason === "error")
                throw new Error("Chat generation failed.");
              const meter = metered(identity, part.totalUsage);
              completedUsage = meter;
              cachedTokens = meter.cachedInputTokens ?? 0;
              meters.push(meter);
              if (part.finishReason === "length") finishReason = "length";
              await registry.record(identity.provider);
              break;
            }
            const next = await cursor.next();
            if (next.done) throw new Error("Chat model stream ended early.");
            part = next.value;
          }
        } catch (error) {
          if (!signal.aborted) await registry.record(identity.provider, error);
          throw error;
        } finally {
          void alerts.citations(counts.invalid_citation ?? 0);
          observation.finish(completedUsage, counts);
          await cursor.return?.();
        }
      }
      if (!answer.trim()) write(insufficientEvidence);
      writer.write({ type: "text-end", id });

      const citations = new Map<string, CitationRecord>();
      for (const marker of answer.matchAll(/\[(S\d+-C\d+)\]/gu)) {
        const code = marker[1];
        if (!code || !usedCitationCodes.has(code)) continue;
        const record = routed.citationLookup.get(code);
        if (record) citations.set(code, record);
      }
      const citationList = [...citations.values()];
      const assistantId = await withTenant(tenantId, async (tx) => {
        const turn = { userId, activeSourceIds };
        await messagesRepo.append(tx, notebookId, {
          ...turn,
          role: "user",
          content: question,
        });
        const assistant = await messagesRepo.append(tx, notebookId, {
          ...turn,
          role: "assistant",
          content: answer,
          citations: citationList,
          retrievalMode: routed.mode,
          modelUsed: prepared
            ? `${prepared.identity.provider}:${prepared.identity.id}`
            : null,
          guardrailMeta: {
            rules: counts,
            usedCitationCodes: [...citations.keys()],
            strippedInvalidCitations: counts.invalid_citation ?? 0,
          },
        });
        for (const meter of meters)
          await usageRepo.record(tx, {
            ...meter,
            userId,
            notebookId,
            traceId: activeTraceId() ?? requestId,
          });
        return assistant.id;
      });
      if (meters.length) await monthlyUsage().refresh(tenantId);
      writer.write({
        type: "data-citation-map",
        data: Object.fromEntries(citations),
      });
      writer.write({ type: "data-saved-message", data: { id: assistantId } });
      writer.write({
        type: "data-retrieval-meta",
        data: { mode: routed.mode, cachedTokens, latencyMs: retrievalLatency },
      });
      writer.write({ type: "finish", finishReason });
    },
  });
  return createUIMessageStreamResponse({ stream });
}
