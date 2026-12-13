import { randomUUID } from "node:crypto";
import {
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";
import {
  chunksRepo,
  contextCaches,
  createTenantDatabase,
  notebooksRepo,
  sourcesRepo,
  usageLedger,
} from "@repo/db";
import { loadEnv } from "@repo/shared/env";
import {
  INGESTION_QUEUE,
  ingestionRetry,
  sourceObjectKey,
  type SourceObject,
} from "@repo/shared/ingestion";
import { QueueEvents } from "bullmq";
import { and, eq } from "drizzle-orm";
import { Redis } from "ioredis";
import postgres from "postgres";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createIngestionRuntime } from "./runtime.js";
import { createIngestionStorage } from "./storage.js";

function samplePdf() {
  const text =
    "BT /F1 12 Tf 72 720 Td (The Phase Four PDF railway timetable.) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
  ];
  let pdf = "%PDF-1.4\n";
  const offsets = objects.map((object, index) => {
    const offset = pdf.length;
    pdf += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${offsets.length + 1}\n0000000000 65535 f \n`;
  pdf += offsets
    .map((offset) => `${String(offset).padStart(10, "0")} 00000 n \n`)
    .join("");
  pdf += `trailer\n<< /Root 1 0 R /Size ${offsets.length + 1} >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(pdf);
}

const env = loadEnv({
  NODE_ENV: "test",
  APP_URL: "http://127.0.0.1:3000",
  BETTER_AUTH_URL: "http://127.0.0.1:3000",
  BETTER_AUTH_SECRET: "integration-only auth fixture secret".repeat(2),
  CACHE_DELIMITER_SECRET: "integration-only delimiter secret".repeat(2),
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
  CLAMAV_HOST: "127.0.0.1",
});

describe.runIf(process.env.WORKER_INTEGRATION === "1")(
  "BullMQ ingestion with local services",
  () => {
    const tenantId = randomUUID();
    const otherTenantId = randomUUID();
    const prefix = `ingestion-integration-${randomUUID()}`;
    const userId = randomUUID();
    const embedded: string[] = [];
    const published: unknown[] = [];
    let notebookId: string;
    let runtime: ReturnType<typeof createIngestionRuntime>;
    let db: ReturnType<typeof createTenantDatabase>;
    let migrator: ReturnType<typeof postgres>;
    let s3: S3Client;
    let subscriber: Redis;
    let events: QueueEvents;

    beforeAll(async () => {
      migrator = postgres(env.DATABASE_MIGRATOR_URL ?? "");
      db = createTenantDatabase(env.DATABASE_URL);
      await migrator`INSERT INTO tenants (id,name) VALUES (${tenantId}, 'ingestion fixture'),(${otherTenantId},'isolation fixture')`;
      const notebook = await db.withTenant(tenantId, async (tx) => {
        const notebook = await notebooksRepo.create(tx, {
          userId,
          title: "Ingestion fixture",
        });
        await tx.insert(contextCaches).values({
          tenantId,
          notebookId: notebook.id,
          fingerprint: "fixture-cache",
          provider: "google",
          modelId: "fixture",
          providerCacheId: "fixture-cache-id",
          tokenCount: 12,
          expiresAt: new Date(Date.now() + 60_000),
        });
        return notebook;
      });
      notebookId = notebook.id;
      s3 = new S3Client({
        ...(env.S3_ENDPOINT && { endpoint: env.S3_ENDPOINT }),
        region: env.S3_REGION,
        forcePathStyle: true,
        credentials: {
          accessKeyId: env.S3_ACCESS_KEY_ID,
          secretAccessKey: env.S3_SECRET_ACCESS_KEY,
        },
      });
      subscriber = new Redis(env.REDIS_URL);
      subscriber.on("message", (_channel, message) => {
        published.push(JSON.parse(message));
      });
      await subscriber.subscribe(`notebook:${notebookId}:events`);
      events = new QueueEvents(INGESTION_QUEUE, {
        prefix,
        connection: { host: "127.0.0.1", port: 6379 },
      });
      runtime = createIngestionRuntime(env, {
        prefix,
        scanner: async (texts) =>
          texts.map((text) => text.includes("fixture-quarantine-marker")),
        models: {
          async embed(texts) {
            embedded.push(...texts);
            return {
              vectors: texts.map(() => Array<number>(1536).fill(0.025)),
              inputTokens: texts.length,
              outputTokens: 0,
              modelId: "fixture",
              provider: "fixture",
            };
          },
          async summarize() {
            return {
              inputTokens: 30,
              outputTokens: 20,
              modelId: "fixture",
              provider: "fixture",
              summary: {
                summary:
                  "This source describes an example railway and its operating timetable.",
                keyTopics: ["rail operations", "operating hours"],
                suggestedQuestions: [
                  "When does it open?",
                  "How many stops are listed?",
                  "Which trains operate here?",
                ],
              },
            };
          },
        },
      });
      await Promise.all([
        events.waitUntilReady(),
        runtime.worker.waitUntilReady(),
      ]);
    }, 20_000);

    afterAll(async () => {
      const storage = createIngestionStorage(env);
      try {
        await events?.close();
        await runtime?.worker.close();
        await runtime?.queue.obliterate();
        if (notebookId) await storage.purgeNotebook({ tenantId, notebookId });
        if (migrator) {
          for (const id of [tenantId, otherTenantId]) {
            await migrator.begin(async (tx) => {
              await tx`SELECT set_config('app.current_tenant_id', ${id}, true)`;
              await tx`DELETE FROM usage_ledger WHERE tenant_id = ${id}`;
              await tx`DELETE FROM tenants WHERE id = ${id}`;
            });
          }
        }
      } finally {
        subscriber?.disconnect();
        s3?.destroy();
        storage.close();
        await Promise.all([runtime?.close(), db?.close(), migrator?.end()]);
      }
    }, 20_000);

    async function upload(type: "pdf" | "markdown", bytes: Buffer) {
      const ref = await db.withTenant(tenantId, async (tx) => {
        const row = await sourcesRepo.create(tx, notebookId, {
          type,
          title: `Fixture ${type}`,
          byteSize: bytes.length,
        });
        const ref = { tenantId, notebookId, sourceId: row.id };
        await sourcesRepo.update(tx, notebookId, row.id, {
          status: "queued",
          storageKey: sourceObjectKey("quarantine", ref),
        });
        return ref;
      });
      const { ETag } = await s3.send(
        new PutObjectCommand({
          Bucket: env.S3_BUCKET,
          Key: sourceObjectKey("quarantine", ref),
          Body: bytes,
        }),
      );
      if (!ETag) throw new Error("Fixture upload lacked ETag");
      return { ...ref, uploadETag: ETag };
    }

    const readSource = (ref: SourceObject) =>
      db.withTenant(tenantId, (tx) =>
        sourcesRepo.findById(tx, notebookId, ref.sourceId),
      );
    const readChunks = (ref: SourceObject) =>
      db.withTenant(tenantId, (tx) =>
        chunksRepo.list(tx, notebookId, ref.sourceId),
      );
    const submit = (ref: SourceObject & { uploadETag: string }) =>
      runtime.queue.add("ingest-source", ref, ingestionRetry);

    it("indexes a PDF and Markdown, then publishes and summarizes them without duplicate writes", async () => {
      const pdf = samplePdf();
      const markdown = Buffer.from(
        "# Timetable\n\nThe first railway service runs at sunrise.\n\nfixture-quarantine-marker",
      );
      const pdfRef = await upload("pdf", pdf);
      const mdRef = await upload("markdown", markdown);
      const wrongTenant = await runtime.queue.add("ingest-source", {
        ...pdfRef,
        tenantId: otherTenantId,
      });
      await wrongTenant.waitUntilFinished(events, 10_000);
      expect((await readSource(pdfRef))?.status).toBe("queued");
      const jobs = await Promise.all([submit(pdfRef), submit(mdRef)]);
      await Promise.all(
        jobs.map((job) => job.waitUntilFinished(events, 20_000)),
      );
      const [pdfSource, mdSource] = await Promise.all([
        readSource(pdfRef),
        readSource(mdRef),
      ]);
      expect(pdfSource).toMatchObject({
        status: "ready",
        pageCount: 1,
        mimeType: "application/pdf",
        storageKey: sourceObjectKey("verified", pdfRef),
        extractedMarkdown: expect.stringContaining("PDF railway timetable"),
      });
      expect(mdSource).toMatchObject({
        status: "ready",
        mimeType: "text/markdown",
        injectionRisk: "high",
        extractedMarkdown: expect.stringContaining("[REDACTED"),
      });
      expect(mdSource?.extractedMarkdown).not.toContain(
        "fixture-quarantine-marker",
      );
      expect(
        embedded.some((input) => input.includes("fixture-quarantine-marker")),
      ).toBe(false);
      expect((await readChunks(pdfRef))[0]).toMatchObject({
        pageNumber: 1,
        chunkCode: "S1-C1",
        startChar: 0,
        embedding: expect.arrayContaining([expect.any(Number)]),
      });
      const mdChunks = await readChunks(mdRef);
      expect(mdChunks[0]).toMatchObject({
        headingPath: "Timetable",
        chunkCode: "S2-C1",
      });
      expect(
        mdChunks.find(({ quarantined }) => quarantined)?.embedding,
      ).toBeNull();

      for (const [ref, bytes] of [
        [pdfRef, pdf],
        [mdRef, markdown],
      ] as const) {
        const saved = await s3.send(
          new GetObjectCommand({
            Bucket: env.S3_BUCKET,
            Key: sourceObjectKey("verified", ref),
          }),
        );
        expect(
          Buffer.from((await saved.Body?.transformToByteArray()) ?? []),
        ).toEqual(bytes);
        await expect(
          s3.send(
            new HeadObjectCommand({
              Bucket: env.S3_BUCKET,
              Key: sourceObjectKey("quarantine", ref),
            }),
          ),
        ).rejects.toMatchObject({ $metadata: { httpStatusCode: 404 } });
        await expect
          .poll(async () => (await readSource(ref))?.summary)
          .toContain("example railway");
        expect(published).toContainEqual({
          type: "source.updated",
          sourceId: ref.sourceId,
          status: "ready",
        });
      }

      const repeat = await submit(mdRef);
      await repeat.waitUntilFinished(events, 10_000);
      expect(await readChunks(mdRef)).toEqual(mdChunks);
      const state = await db.withTenant(tenantId, async (tx) => ({
        notebook: await notebooksRepo.findById(tx, notebookId),
        caches: await tx
          .select()
          .from(contextCaches)
          .where(
            and(
              eq(contextCaches.tenantId, tenantId),
              eq(contextCaches.notebookId, notebookId),
            ),
          ),
        usage: await tx
          .select()
          .from(usageLedger)
          .where(
            and(
              eq(usageLedger.tenantId, tenantId),
              eq(usageLedger.notebookId, notebookId),
            ),
          ),
      }));
      expect(state.notebook?.totalTokens).toBe(
        (pdfSource?.tokenCount ?? 0) + (mdSource?.tokenCount ?? 0),
      );
      expect(state.caches).toEqual([]);
      expect(state.usage.map(({ operation }) => operation).sort()).toEqual([
        "embedding",
        "embedding",
        "summary",
        "summary",
      ]);
    }, 45_000);

    it("rejects a changed upload and a live EICAR detection before parsing", async () => {
      const eicar = Buffer.from(
        [
          "X5O!P%@AP[4",
          "\\PZX54(P^)7CC)7}",
          "$EICAR-STANDARD-",
          "ANTIVIRUS-TEST-FILE!$H+H*",
        ].join(""),
      );
      const malicious = await upload("markdown", eicar);
      const malwareJob = await submit(malicious);
      await expect(
        malwareJob.waitUntilFinished(events, 10_000),
      ).rejects.toThrow("MALWARE_DETECTED");
      expect((await readSource(malicious))?.errorCode).toBe("MALWARE_DETECTED");
      await expect(
        s3.send(
          new HeadObjectCommand({
            Bucket: env.S3_BUCKET,
            Key: sourceObjectKey("quarantine", malicious),
          }),
        ),
      ).rejects.toMatchObject({ $metadata: { httpStatusCode: 404 } });
      expect(await readChunks(malicious)).toEqual([]);

      const changed = await upload("markdown", Buffer.from("original"));
      await s3.send(
        new PutObjectCommand({
          Bucket: env.S3_BUCKET,
          Key: sourceObjectKey("quarantine", changed),
          Body: Buffer.from("modified"),
        }),
      );
      const changedJob = await submit(changed);
      await expect(
        changedJob.waitUntilFinished(events, 10_000),
      ).rejects.toThrow("VALIDATION_ERROR");
      expect((await readSource(changed))?.status).toBe("failed");
      expect(await readChunks(changed)).toEqual([]);
    }, 30_000);
  },
);
