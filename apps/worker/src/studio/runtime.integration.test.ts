import { randomUUID } from "node:crypto";
import { GetObjectCommand, S3Client } from "@aws-sdk/client-s3";
import {
  artifactsRepo,
  chunksRepo,
  createTenantDatabase,
  notebooksRepo,
  sourcesRepo,
  usageLedger,
} from "@repo/db";
import {
  artifactPromptVersions,
  type AudioTurn,
} from "@repo/shared/artifact-schemas";
import { loadEnv } from "@repo/shared/env";
import { AppError } from "@repo/shared/errors";
import { INGESTION_QUEUE } from "@repo/shared/ingestion";
import {
  artifactAudioKey,
  STUDIO_QUEUE,
  type StudioJob,
} from "@repo/shared/studio-job";
import { Queue, QueueEvents } from "bullmq";
import { eq } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createIngestionStorage } from "../storage.js";
import { createIngestionRuntime } from "../runtime.js";
import { stitchAudio } from "./ffmpeg.js";
import type { StudioDependencies } from "./processor.js";
import { createStudioRuntime } from "./runtime.js";

const env = loadEnv({
  NODE_ENV: "test",
  APP_URL: "http://127.0.0.1:3000",
  BETTER_AUTH_URL: "http://127.0.0.1:3000",
  BETTER_AUTH_SECRET: "studio fixture secret ".repeat(3).trim(),
  CACHE_DELIMITER_SECRET: "studio delimiter fixture ".repeat(3).trim(),
  DATABASE_URL:
    "postgresql://app_user:app_dev_password@127.0.0.1:5432/notebook_studio",
  DATABASE_MIGRATOR_URL:
    "postgresql://db_migrator:migrator_dev_password@127.0.0.1:5432/notebook_studio",
  REDIS_URL: "redis://127.0.0.1:6379",
  S3_ENDPOINT: "http://127.0.0.1:9000",
  S3_REGION: "us-east-1",
  S3_BUCKET: "notebook-studio-dev",
  S3_ACCESS_KEY_ID: "minioadmin",
  S3_SECRET_ACCESS_KEY: "minioadmin",
  S3_FORCE_PATH_STYLE: "true",
  SSRF_EGRESS_PROXY_URL: "http://127.0.0.1:4750",
  FFMPEG_PATH: process.env.FFMPEG_PATH,
  FFPROBE_PATH: process.env.FFPROBE_PATH,
});
const original = "The verbatim experiment found 12 participants.";
const refs = ["S1-C1"];
const fixtureUsage = {
  provider: "google",
  model: "studio-fixture",
  inputTokens: 33,
  cachedInputTokens: 3,
  outputTokens: 12,
};
const payloads = {
  faq: {
    title: "Fixture FAQ",
    items: [{ question: "How many?", answer: "12.", refs }],
  },
  timeline: {
    title: "Fixture timeline",
    events: [
      {
        dateLabel: "Q1",
        headline: "Experiment",
        summary: "The study started.",
        refs,
      },
    ],
  },
  study_guide: {
    title: "Fixture guide",
    shortAnswerQuestions: [{ q: "How many?", a: "12.", refs }],
    essayPrompts: [],
    glossary: [],
  },
  mind_map: {
    rootId: "root",
    nodes: [{ id: "root", label: "Sample", summary: original, refs }],
    edges: [],
  },
};

describe.runIf(process.env.STUDIO_INTEGRATION === "1")(
  "Studio BullMQ worker with local PostgreSQL, Redis, and R2-compatible storage",
  () => {
    const tenantId = randomUUID();
    const userId = randomUUID();
    const prefix = `studio-test-${randomUUID()}`;
    let notebookId: string;
    let sourceId: string;
    let db: ReturnType<typeof createTenantDatabase>;
    let migrator: ReturnType<typeof postgres>;
    let redis: Redis;
    let events: QueueEvents;
    let queue: Queue<StudioJob>;
    let studio: ReturnType<typeof createStudioRuntime>;
    const generationCalls: string[] = [];
    const auditedEvidence: string[] = [];
    let successfulRewrites = 0;
    let speechRuns = 0;

    const models: StudioDependencies["models"] = (meter) => {
      let blocked = false;
      let audited = false;
      return {
        async artifact(type, context) {
          expect([...context.allowedChunkIds]).toEqual(refs);
          generationCalls.push(type);
          meter(fixtureUsage);
          return payloads[type];
        },
        async chapter(context) {
          expect(context.systemPrefix).toContain(original);
          expect(context.systemPrefix).not.toContain("hidden evidence");
          expect(context.systemPrefix).not.toContain("deselected evidence");
          expect([...context.allowedChunkIds]).toEqual(refs);
          meter(fixtureUsage);
          return [{ code: "S1-C1", summary: "A condensed chapter summary." }];
        },
        async script(context, options) {
          expect(context.mode).toBe("hybrid_rag");
          expect(context.systemPrefix).toContain(
            "A condensed chapter summary.",
          );
          blocked = options.focusPrompt === "block";
          meter(fixtureUsage);
          return {
            title: "Briefing",
            turns: Array.from({ length: 6 }, (_, index) => ({
              id: `turn-${index}`,
              speaker: index % 2 === 0 ? "HostA" : "HostB",
              text:
                index === 0
                  ? "There were 25 participants."
                  : "The source describes the experiment.",
              sourceRefs: refs,
            })),
          };
        },
        async audit(evidence) {
          auditedEvidence.push(
            ...evidence.flatMap(({ passages }) =>
              passages.map(({ text }) => text),
            ),
          );
          meter(fixtureUsage);
          if (!audited || blocked) {
            audited = true;
            return {
              overallScore: 0.85,
              unsupportedTurns: [
                {
                  turnId: "turn-0",
                  reason: "Unsupported participant count.",
                  suggestedFix: "Say 12 participants.",
                },
              ],
            };
          }
          return { overallScore: 0.98, unsupportedTurns: [] };
        },
        async rewrite(evidence) {
          meter(fixtureUsage);
          if (!blocked) successfulRewrites++;
          return {
            turns: evidence.map(({ turn }) => ({
              ...turn,
              text: "There were 12 participants.",
            })),
          };
        },
      };
    };

    async function masterAudio(turns: readonly AudioTurn[]) {
      speechRuns++;
      if (speechRuns === 1)
        throw new AppError(
          "PROVIDER_UNAVAILABLE",
          "Synthetic speech retry.",
          503,
        );
      expect(turns[0]?.text).toBe("There were 12 participants.");
      const parts = turns.map((turn) => {
        const bytes = Buffer.alloc(48_000);
        const frequency = turn.speaker === "HostA" ? 440 : 660;
        for (let i = 0; i < 24_000; i++)
          bytes.writeInt16LE(
            Math.round(
              3_000 * Math.sin((i * frequency * Math.PI * 2) / 24_000),
            ),
            i * 2,
          );
        return { bytes, format: "pcm24" as const };
      });
      const audio = await stitchAudio(parts, {
        ffmpeg: env.FFMPEG_PATH,
        ffprobe: env.FFPROBE_PATH,
      });
      return { ...audio, provider: "fixture", model: "synthetic-tone" };
    }

    beforeAll(async () => {
      migrator = postgres(env.DATABASE_MIGRATOR_URL ?? "");
      db = createTenantDatabase(env.DATABASE_URL);
      await migrator`INSERT INTO public.tenants (id, name) VALUES (${tenantId}, 'studio fixture')`;
      const fixture = await db.withTenant(tenantId, async (tx) => {
        const notebook = await notebooksRepo.create(tx, {
          title: "Worker fixture",
          userId,
        });
        const selected = await sourcesRepo.create(tx, notebook.id, {
          type: "markdown",
          title: "Selected report",
        });
        const other = await sourcesRepo.create(tx, notebook.id, {
          type: "markdown",
          title: "Other report",
        });
        await chunksRepo.replace(tx, notebook.id, selected.id, [
          { content: original, tokenCount: 50 },
          { content: "hidden evidence", tokenCount: 5, quarantined: true },
        ]);
        await chunksRepo.replace(tx, notebook.id, other.id, [
          { content: "deselected evidence", tokenCount: 6 },
        ]);
        await sourcesRepo.update(tx, notebook.id, selected.id, {
          status: "ready",
          tokenCount: 200_000,
          contentHash: "selected-fixture",
        });
        await sourcesRepo.update(tx, notebook.id, other.id, {
          status: "ready",
          tokenCount: 6,
          contentHash: "other-fixture",
        });
        return { notebook, selected };
      });
      notebookId = fixture.notebook.id;
      sourceId = fixture.selected.id;
      redis = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null });
      events = new QueueEvents(STUDIO_QUEUE, { prefix, connection: redis });
      queue = new Queue(STUDIO_QUEUE, { prefix, connection: redis });
      studio = createStudioRuntime(env, { prefix, models, masterAudio });
      await Promise.all([
        events.waitUntilReady(),
        studio.worker.waitUntilReady(),
      ]);
    });

    afterAll(async () => {
      try {
        await studio?.close();
        await queue?.obliterate({ force: true });
        await queue?.close();
        await events?.close();
        if (notebookId) {
          const storage = createIngestionStorage(env);
          try {
            await storage.purgeNotebook({ tenantId, notebookId });
          } finally {
            storage.close();
          }
        }
        await migrator?.begin(async (tx) => {
          await tx`SELECT set_config('app.current_tenant_id', ${tenantId}, true)`;
          await tx`DELETE FROM public.usage_ledger WHERE tenant_id = ${tenantId}`;
          await tx`DELETE FROM public.tenants WHERE id = ${tenantId}`;
        });
      } finally {
        redis?.disconnect();
        await Promise.all([db?.close(), migrator?.end()]);
      }
    });

    async function enqueue(
      type: keyof typeof payloads | "audio_overview",
      focusPrompt?: string,
    ) {
      const row = await db.withTenant(tenantId, (tx) =>
        artifactsRepo.create(tx, notebookId, {
          userId,
          type,
          title: "Starting title",
          sourceSnapshotIds: [sourceId],
          promptVersion: artifactPromptVersions[type],
        }),
      );
      const data: StudioJob = {
        tenantId,
        notebookId,
        artifactId: row.id,
        options: { length: "short", ...(focusPrompt ? { focusPrompt } : {}) },
      };
      const job = await queue.add("generate-artifact", data, {
        jobId: `generate-artifact-${row.id}`,
        attempts: 2,
      });
      return { row, job, data };
    }

    it("generates all four structured artifact types through the queue, with usage", async () => {
      const types = ["faq", "timeline", "study_guide", "mind_map"] as const;
      for (const type of types) {
        const { row, job } = await enqueue(type);
        await job.waitUntilFinished(events, 25_000);
        const saved = await db.withTenant(tenantId, (tx) =>
          artifactsRepo.findById(tx, notebookId, row.id),
        );
        expect(saved).toMatchObject({
          status: "ready",
          payload: payloads[type],
        });
      }
      expect(generationCalls).toEqual([...types]);
    }, 75_000);

    it("indexes the captured promoted Markdown even if the original note is edited", async () => {
      const snapshot =
        "The immutable note snapshot contains the original research finding and context.";
      const ref = await db.withTenant(tenantId, async (tx) => {
        const note = await artifactsRepo.create(tx, notebookId, {
          userId,
          type: "note",
          title: "Snapshot fixture",
          sourceSnapshotIds: [],
          promptVersion: artifactPromptVersions.note,
          payload: { markdown: "A subsequent edit." },
        });
        await artifactsRepo.update(tx, notebookId, note.id, {
          status: "ready",
        });
        const source = await sourcesRepo.create(tx, notebookId, {
          type: "note",
          title: "Snapshot fixture",
          originArtifactId: note.id,
        });
        await sourcesRepo.update(tx, notebookId, source.id, {
          status: "queued",
          extractedMarkdown: snapshot,
        });
        return { tenantId, notebookId, sourceId: source.id };
      });
      const ingestion = createIngestionRuntime(env, {
        prefix,
        scanner: async (documents) => documents.map(() => false),
        models: {
          async embed(values) {
            return {
              vectors: values.map(() => [1, ...Array<number>(1535).fill(0)]),
              inputTokens: 10,
              outputTokens: 0,
              provider: "fixture",
              modelId: "embed",
            };
          },
          async summarize() {
            return {
              summary: {
                summary: "This sample describes a captured research note.",
                keyTopics: ["Research", "Notes"],
                suggestedQuestions: [
                  "What was the finding?",
                  "What is the research context?",
                  "What was recorded?",
                ],
              },
              inputTokens: 10,
              outputTokens: 10,
              provider: "fixture",
              modelId: "summary",
            };
          },
        },
      });
      const ingestionEvents = new QueueEvents(INGESTION_QUEUE, {
        prefix,
        connection: redis,
      });
      try {
        await ingestionEvents.waitUntilReady();
        const job = await ingestion.queue.add("ingest-source", ref);
        await job.waitUntilFinished(ingestionEvents, 15_000);
        const { source, chunks } = await db.withTenant(
          tenantId,
          async (tx) => ({
            source: await sourcesRepo.findById(tx, notebookId, ref.sourceId),
            chunks: await chunksRepo.list(tx, notebookId, ref.sourceId),
          }),
        );
        expect(source).toMatchObject({
          status: "ready",
          type: "note",
          storageKey: null,
        });
        expect(chunks.map(({ content }) => content).join(" ")).toContain(
          snapshot,
        );
        expect(chunks[0]?.chunkCode).toMatch(/^S\d+-C1$/u);
      } finally {
        await ingestion.worker.close();
        await ingestion.queue.obliterate({ force: true });
        await ingestionEvents.close();
        await ingestion.close();
      }
    }, 30_000);

    it("resumes verified audio after a retry and publishes one durable MP3 and ledger charge", async () => {
      const { row, job, data } = await enqueue("audio_overview");
      await job.waitUntilFinished(events, 30_000);
      const saved = await db.withTenant(tenantId, (tx) =>
        artifactsRepo.findById(tx, notebookId, row.id),
      );
      expect(saved).toMatchObject({
        status: "ready",
        audioKey: artifactAudioKey(data),
        payload: {
          faithfulnessScore: 0.98,
          script: expect.arrayContaining([
            expect.objectContaining({ startSec: 0, endSec: 1 }),
          ]),
        },
      });
      expect(successfulRewrites).toBe(1);
      expect(speechRuns).toBe(2);
      expect(new Set(auditedEvidence)).toEqual(new Set([original]));

      const replay = await queue.add("generate-artifact", data, {
        jobId: `replay-${row.id}`,
      });
      await replay.waitUntilFinished(events, 10_000);
      expect(speechRuns).toBe(2);
      const usage = await db.withTenant(tenantId, (tx) =>
        tx.select().from(usageLedger).where(eq(usageLedger.traceId, row.id)),
      );
      expect(usage).toHaveLength(2);
      expect(
        usage.find(({ operation }) => operation === "audio_tts"),
      ).toMatchObject({ audioSeconds: 8, provider: "fixture" });
      const month = new Date().toISOString().slice(0, 7);
      expect(await redis.get(`quota:${tenantId}:${month}:audio_seconds`)).toBe(
        "8",
      );
      const s3 = new S3Client({
        region: env.S3_REGION,
        ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT } : {}),
        forcePathStyle: true,
        credentials: {
          accessKeyId: env.S3_ACCESS_KEY_ID,
          secretAccessKey: env.S3_SECRET_ACCESS_KEY,
        },
      });
      try {
        const audio = await s3.send(
          new GetObjectCommand({
            Bucket: env.S3_BUCKET,
            Key: artifactAudioKey(data),
            Range: "bytes=0-255",
          }),
        );
        expect(audio.ContentType).toBe("audio/mpeg");
        expect((await audio.Body?.transformToByteArray())?.length).toBe(256);
      } finally {
        s3.destroy();
      }
    }, 55_000);

    it("keeps unfaithful and over-quota scripts away from synthesis", async () => {
      const before = speechRuns;
      const blocked = await enqueue("audio_overview", "block");
      await expect(
        blocked.job.waitUntilFinished(events, 15_000),
      ).rejects.toThrow("GUARDRAIL_BLOCKED");
      await migrator`UPDATE public.tenants SET monthly_audio_seconds_quota = 0 WHERE id = ${tenantId}`;
      const unavailable = await enqueue("audio_overview");
      await expect(
        unavailable.job.waitUntilFinished(events, 15_000),
      ).rejects.toThrow("QUOTA_EXCEEDED");
      expect(speechRuns).toBe(before);
      for (const { row } of [blocked, unavailable]) {
        const saved = await db.withTenant(tenantId, (tx) =>
          artifactsRepo.findById(tx, notebookId, row.id),
        );
        expect(saved).toMatchObject({
          status: "failed",
          audioDurationSeconds: null,
          audioKey: null,
        });
      }
    }, 55_000);
  },
);
