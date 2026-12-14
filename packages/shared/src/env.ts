import { Buffer } from "node:buffer";
import { env } from "node:process";
import { z } from "zod";
import { AppError } from "./errors.js";

const httpUrl = z
  .string()
  .url()
  .regex(/^https?:\/\//i);
const postgresUrl = z
  .string()
  .url()
  .regex(/^postgres(?:ql)?:\/\//i);
const redisUrl = z
  .string()
  .url()
  .regex(/^rediss?:\/\//i);
const nonEmpty = z.string().trim().min(1);
const secret = z
  .string()
  .refine(
    (value) =>
      value.trim() === value &&
      Buffer.byteLength(value) >= 32 &&
      !value.startsWith("replace-with-"),
  );
const positiveInteger = z
  .string()
  .regex(/^\d+$/)
  .transform(Number)
  .pipe(z.number().int().positive().safe());
const flag = z.enum(["true", "false"]).transform((value) => value === "true");
const optionalText = z.preprocess(
  (value) => (value === "" ? undefined : value),
  nonEmpty.optional(),
);
const optionalHttpUrl = z.preprocess(
  (value) => (value === "" ? undefined : value),
  httpUrl.optional(),
);
const pricing = z.record(
  z.string(),
  z
    .object({
      input: z.number().finite().nonnegative(),
      cachedInput: z.number().finite().nonnegative(),
      output: z.number().finite().nonnegative(),
    })
    .strict(),
);
const modelPrices = z
  .string()
  .default("{}")
  .transform((value, ctx): unknown => {
    try {
      return JSON.parse(value);
    } catch {
      ctx.addIssue({ code: "custom", message: "Expected a JSON object" });
      return z.NEVER;
    }
  })
  .pipe(pricing);

const envSchema = z
  .object({
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    APP_URL: httpUrl,
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
    DATABASE_URL: postgresUrl,
    AUTH_DATABASE_URL: postgresUrl.optional(),
    DATABASE_MIGRATOR_URL: postgresUrl.optional(),
    REDIS_URL: redisUrl,
    BETTER_AUTH_SECRET: secret,
    BETTER_AUTH_URL: httpUrl,
    GOOGLE_CLIENT_ID: optionalText,
    GOOGLE_CLIENT_SECRET: optionalText,
    S3_ENDPOINT: optionalHttpUrl,
    S3_REGION: nonEmpty.default("auto"),
    S3_BUCKET: nonEmpty,
    S3_ACCESS_KEY_ID: nonEmpty,
    S3_SECRET_ACCESS_KEY: nonEmpty,
    S3_FORCE_PATH_STYLE: flag.prefault("false"),
    GOOGLE_GENERATIVE_AI_API_KEY: optionalText,
    ANTHROPIC_API_KEY: optionalText,
    OPENAI_API_KEY: optionalText,
    COHERE_API_KEY: optionalText,
    AI_MODEL_FAST: nonEmpty.default("google:gemini-2.5-flash"),
    AI_MODEL_FAST_FALLBACK: nonEmpty.default("openai:gpt-4o-mini"),
    AI_MODEL_FLAGSHIP: nonEmpty.default("google:gemini-2.5-pro"),
    AI_MODEL_FLAGSHIP_FALLBACK: nonEmpty.default("anthropic:claude-sonnet-4-5"),
    AI_MODEL_EMBEDDING: nonEmpty.default("openai:text-embedding-3-small"),
    AI_MODEL_RERANK: nonEmpty.default("cohere:rerank-v3.5"),
    BGE_RERANK_URL: optionalHttpUrl,
    BGE_RERANK_API_KEY: optionalText,
    LONG_CONTEXT_TOKEN_THRESHOLD: positiveInteger.prefault("200000"),
    LLAMAPARSE_API_KEY: optionalText,
    DOCLING_URL: optionalHttpUrl,
    FIRECRAWL_API_KEY: optionalText,
    DEEPGRAM_API_KEY: optionalText,
    TTS_PROVIDER: z
      .enum(["elevenlabs", "openai", "google"])
      .default("elevenlabs"),
    ELEVENLABS_API_KEY: optionalText,
    ELEVENLABS_VOICE_HOST_A: optionalText,
    ELEVENLABS_VOICE_HOST_B: optionalText,
    GOOGLE_TTS_MODEL: nonEmpty
      .regex(/^[\w.-]+$/u)
      .default("gemini-2.5-flash-preview-tts"),
    GOOGLE_TTS_VOICE_HOST_A: nonEmpty.default("Kore"),
    GOOGLE_TTS_VOICE_HOST_B: nonEmpty.default("Puck"),
    OPENAI_TTS_VOICE_HOST_A: nonEmpty.default("alloy"),
    OPENAI_TTS_VOICE_HOST_B: nonEmpty.default("onyx"),
    FFMPEG_PATH: nonEmpty.default("ffmpeg"),
    FFPROBE_PATH: nonEmpty.default("ffprobe"),
    CACHE_DELIMITER_SECRET: secret,
    SSRF_EGRESS_PROXY_URL: httpUrl,
    CLAMAV_HOST: nonEmpty.default("localhost"),
    CLAMAV_PORT: positiveInteger.pipe(z.number().max(65535)).prefault("3310"),
    CLAMAV_ENABLED: flag.prefault("true"),
    GUARDRAIL_PROVIDER: z
      .enum(["lakera", "azure_prompt_shields", "model_armor", "mock"])
      .default("mock"),
    LAKERA_API_KEY: optionalText,
    AZURE_CONTENT_SAFETY_ENDPOINT: optionalHttpUrl,
    AZURE_CONTENT_SAFETY_KEY: optionalText,
    MODEL_ARMOR_URL: optionalHttpUrl,
    MODEL_ARMOR_ACCESS_TOKEN: optionalText,
    GUARDRAIL_TIMEOUT_MS: positiveInteger.prefault("800"),
    GUARDRAIL_PAGERDUTY_ROUTING_KEY: optionalText.pipe(
      z.string().length(32).optional(),
    ),
    GUARDRAIL_FAILURE_MODE: z
      .enum(["fail_closed", "fail_open_deterministic"])
      .default("fail_open_deterministic"),
    LANGFUSE_PUBLIC_KEY: optionalText,
    LANGFUSE_SECRET_KEY: optionalText,
    LANGFUSE_BASE_URL: httpUrl.default("https://cloud.langfuse.com"),
    OTEL_EXPORTER_OTLP_ENDPOINT: optionalHttpUrl,
    AI_MODEL_PRICES_PER_MILLION: modelPrices,
    GROUNDING_EVAL_ENABLED: flag.prefault("false"),
    WORKER_POOL: z.enum(["all", "ingestion", "studio", "evals"]).default("all"),
    GROUNDING_JUDGE_MODEL: nonEmpty
      .regex(/^(openai|anthropic|google):[\w.-]+$/u)
      .default("google:gemini-2.5-flash"),
  })
  .superRefine((config, context) => {
    if (config.WORKER_POOL === "evals" && !config.GROUNDING_EVAL_ENABLED) {
      context.addIssue({ code: "custom", path: ["GROUNDING_EVAL_ENABLED"] });
    }
    if (
      Boolean(config.LANGFUSE_PUBLIC_KEY) !==
        Boolean(config.LANGFUSE_SECRET_KEY) ||
      (config.GROUNDING_EVAL_ENABLED && !config.LANGFUSE_PUBLIC_KEY)
    ) {
      context.addIssue({
        code: "custom",
        path: ["LANGFUSE_PUBLIC_KEY", "LANGFUSE_SECRET_KEY"],
      });
    }
    if (config.NODE_ENV === "production" && !config.CLAMAV_ENABLED) {
      context.addIssue({ code: "custom", path: ["CLAMAV_ENABLED"] });
    }
    if (
      config.NODE_ENV === "production" &&
      config.GUARDRAIL_PROVIDER === "mock"
    ) {
      context.addIssue({ code: "custom", path: ["GUARDRAIL_PROVIDER"] });
    }
    if (config.GUARDRAIL_PROVIDER === "lakera" && !config.LAKERA_API_KEY) {
      context.addIssue({ code: "custom", path: ["LAKERA_API_KEY"] });
    }
    if (config.GUARDRAIL_PROVIDER === "azure_prompt_shields") {
      for (const key of [
        "AZURE_CONTENT_SAFETY_ENDPOINT",
        "AZURE_CONTENT_SAFETY_KEY",
      ] as const) {
        if (!config[key]) context.addIssue({ code: "custom", path: [key] });
      }
    }
    if (config.GUARDRAIL_PROVIDER === "model_armor") {
      for (const key of [
        "MODEL_ARMOR_URL",
        "MODEL_ARMOR_ACCESS_TOKEN",
      ] as const) {
        if (!config[key]) context.addIssue({ code: "custom", path: [key] });
      }
    }
  });

export type Env = z.infer<typeof envSchema>;

export function loadEnv(
  input: Readonly<Record<string, string | undefined>> = env,
): Env {
  const parsed = envSchema.safeParse(input);
  if (parsed.success) return parsed.data;

  const invalidKeys = [
    ...new Set(parsed.error.issues.map((issue) => issue.path.join("."))),
  ];
  throw new AppError(
    "VALIDATION_ERROR",
    `Invalid environment variables: ${invalidKeys.join(", ")}`,
    500,
    {
      invalidKeys,
    },
  );
}
