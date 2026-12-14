import { spawn } from "node:child_process";
import { Buffer } from "node:buffer";
import { randomBytes } from "node:crypto";
import { once } from "node:events";
import process from "node:process";
import { fileURLToPath, URL } from "node:url";
import { loadEnv } from "../../packages/shared/dist/env.js";
import { createIngestionRuntime } from "../../apps/worker/dist/runtime.js";
import { createStudioRuntime } from "../../apps/worker/dist/studio/runtime.js";
import { stitchAudio } from "../../apps/worker/dist/studio/ffmpeg.js";

const port = Number(process.env.E2E_PORT ?? 3307);
if (!Number.isInteger(port) || port < 1024 || port > 65535)
  throw new Error("Invalid E2E port.");
const app = `http://127.0.0.1:${port}`;
const configuration = {
  NODE_ENV: "test",
  APP_URL: app,
  BETTER_AUTH_URL: app,
  BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
  CACHE_DELIMITER_SECRET: randomBytes(32).toString("hex"),
  DATABASE_URL:
    "postgresql://app_user:app_dev_password@127.0.0.1:5432/notebook_studio",
  AUTH_DATABASE_URL:
    "postgresql://auth_runtime:auth_dev_password@127.0.0.1:5432/notebook_studio",
  REDIS_URL: "redis://127.0.0.1:6379/14",
  S3_ENDPOINT: "http://127.0.0.1:9000",
  S3_REGION: "us-east-1",
  S3_BUCKET: "notebook-studio-dev",
  S3_ACCESS_KEY_ID: "minioadmin",
  S3_SECRET_ACCESS_KEY: "minioadmin",
  S3_FORCE_PATH_STYLE: "true",
  SSRF_EGRESS_PROXY_URL: "http://127.0.0.1:4750",
  CLAMAV_HOST: "127.0.0.1",
  GUARDRAIL_PROVIDER: "mock",
  GOOGLE_GENERATIVE_AI_API_KEY: "playwright-fixture",
  FFMPEG_PATH: process.env.FFMPEG_PATH ?? "ffmpeg",
  FFPROBE_PATH: process.env.FFPROBE_PATH ?? "ffprobe",
  LOG_LEVEL: "silent",
};
const env = loadEnv(configuration);

const ingestion = createIngestionRuntime(env, {
  scanner: async (documents) => documents.map(() => false),
  models: {
    async embed(values) {
      await new Promise((resolve) => globalThis.setTimeout(resolve, 450));
      return {
        vectors: values.map(() => [1, ...Array(1535).fill(0)]),
        inputTokens: 20,
        outputTokens: 0,
        provider: "fixture",
        modelId: "embedding",
      };
    },
    async summarize() {
      return {
        summary: {
          summary:
            "The source describes the coastal station survey and its results.",
          keyTopics: ["Survey", "Stations"],
          suggestedQuestions: [
            "How many stations were measured?",
            "What did the survey measure?",
            "What should we investigate next?",
          ],
        },
        provider: "fixture",
        modelId: "summary",
        inputTokens: 20,
        outputTokens: 20,
      };
    },
  },
});

function refsFor(context) {
  return [...context.allowedChunkIds].slice(0, 1);
}
const studio = createStudioRuntime(env, {
  models(meter) {
    const record = () =>
      meter({
        provider: "fixture",
        model: "studio",
        inputTokens: 30,
        cachedInputTokens: 0,
        outputTokens: 15,
      });
    return {
      async chapter(context) {
        record();
        return refsFor(context).map((code) => ({
          code,
          summary: "The survey measured 47 stations.",
        }));
      },
      async artifact(type, context) {
        record();
        const refs = refsFor(context);
        return {
          faq: {
            title: "Survey FAQ",
            items: [
              {
                question: "How many stations?",
                answer: "The survey measured 47 stations.",
                refs,
              },
            ],
          },
          timeline: {
            title: "Survey timeline",
            events: [
              {
                dateLabel: "Q1",
                headline: "Coastal survey",
                summary: "The team measured 47 stations.",
                refs,
              },
            ],
          },
          study_guide: {
            title: "Survey study guide",
            shortAnswerQuestions: [
              { q: "What did the team measure?", a: "47 stations.", refs },
            ],
            essayPrompts: ["Compare the observations."],
            glossary: [],
          },
          mind_map: {
            rootId: "root",
            nodes: [
              {
                id: "root",
                label: "Station survey",
                summary: "A coastal station survey.",
                refs,
              },
              {
                id: "sample",
                label: "Sample size",
                summary: "47 stations.",
                parentId: "root",
                refs,
              },
            ],
            edges: [{ id: "sample-edge", source: "root", target: "sample" }],
          },
        }[type];
      },
      async script(context) {
        record();
        return {
          title: "Coastal audio briefing",
          turns: Array.from({ length: 6 }, (_, index) => ({
            id: `turn-${index}`,
            speaker: index % 2 === 0 ? "HostA" : "HostB",
            text:
              index === 0
                ? "The survey measured 47 stations."
                : "Let's look at the survey.",
            sourceRefs: index === 0 ? refsFor(context) : [],
          })),
        };
      },
      async audit() {
        record();
        return { overallScore: 1, unsupportedTurns: [] };
      },
      async rewrite() {
        return { turns: [] };
      },
    };
  },
  async masterAudio(turns) {
    const audio = turns.map((turn) => {
      const bytes = Buffer.alloc(48_000);
      const frequency = turn.speaker === "HostA" ? 440 : 660;
      for (let index = 0; index < 24_000; index++)
        bytes.writeInt16LE(
          Math.round(
            3_000 * Math.sin((index * frequency * Math.PI * 2) / 24_000),
          ),
          index * 2,
        );
      return { bytes, format: "pcm24" };
    });
    return {
      ...(await stitchAudio(audio, {
        ffmpeg: env.FFMPEG_PATH,
        ffprobe: env.FFPROBE_PATH,
      })),
      provider: "fixture",
      model: "synthetic",
    };
  },
});

await Promise.all([
  ingestion.worker.waitUntilReady(),
  studio.worker.waitUntilReady(),
]);
const webRoot = fileURLToPath(new URL("../../apps/web/", import.meta.url));
const preload = new URL("model-fixture.mjs", import.meta.url).href;
const server = spawn(
  process.execPath,
  ["--import", preload, ".next/standalone/apps/web/server.js"],
  {
    cwd: webRoot,
    env: {
      ...process.env,
      ...configuration,
      HOSTNAME: "127.0.0.1",
      PORT: String(port),
      GUARDRAIL_PROVIDER: "model_armor",
      GUARDRAIL_FAILURE_MODE: "fail_closed",
      MODEL_ARMOR_URL: "https://classifier.example.test/sanitize",
      MODEL_ARMOR_ACCESS_TOKEN: "fixture-only",
    },
    stdio: "inherit",
    windowsHide: true,
  },
);
let stopping = false;
async function stop() {
  if (stopping) return;
  stopping = true;
  if (server.exitCode === null) server.kill();
  await Promise.allSettled([ingestion.close(), studio.close()]);
}
process.once("SIGTERM", () => {
  void stop();
});
process.once("SIGINT", () => {
  void stop();
});
const [status] = await once(server, "exit");
await stop();
process.exitCode = typeof status === "number" ? status : 0;
