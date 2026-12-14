import { createHash } from "node:crypto";
import { chunkDocument, countTokens } from "@repo/ai/chunker";
import type { EmbedSource, SummarizeSource } from "@repo/ai/source-models";
import {
  artifactsRepo,
  chunksRepo,
  contextCaches,
  notebooks,
  notebooksRepo,
  sources,
  sourcesRepo,
  requireTokenQuota,
  usageRepo,
  type DbTransaction,
  type createTenantDatabase,
  type MonthlyUsage,
} from "@repo/db";
import type { ScanUpload } from "@repo/security/clamav";
import {
  MAX_UPLOAD_BYTES,
  verifyUploadType,
  type UploadKind,
} from "@repo/security/magic-bytes";
import {
  scanDocumentSegments,
  scrubDocumentText,
  type DocumentScanner,
} from "@repo/security/sanitizer";
import { AppError } from "@repo/shared/errors";
import { noteArtifactSchema } from "@repo/shared/artifact-schemas";
import { sourceObjectKey, type SourceObject } from "@repo/shared/ingestion";
import type { SourceStatus } from "@repo/shared/types";
import { and, eq, sql } from "drizzle-orm";
import { assembleDocument, markdownPassages } from "./document.js";
import type { createDocumentParser } from "./document-parsers.js";
import type {
  createAudioParser,
  createWebParser,
  createYouTubeParser,
} from "./media-parsers.js";
import type { createIngestionStorage } from "./storage.js";

type Source = typeof sources.$inferSelect;
type WithTenant = ReturnType<typeof createTenantDatabase>["withTenant"];
type ContentUpload = { bytes: Buffer; mime: string; kind: UploadKind };
interface Dependencies {
  withTenant: WithTenant;
  counters?: MonthlyUsage;
  storage: ReturnType<typeof createIngestionStorage>;
  malware: ScanUpload;
  scan: DocumentScanner;
  document: ReturnType<typeof createDocumentParser>;
  web: ReturnType<typeof createWebParser>;
  youtube: ReturnType<typeof createYouTubeParser>;
  audio: ReturnType<typeof createAudioParser>;
  embed: EmbedSource;
  summarize: SummarizeSource;
  publish: (ref: SourceObject, status: SourceStatus) => Promise<void>;
  enqueueSummary: (ref: SourceObject) => Promise<void>;
  audit: (event: string, ref: SourceObject) => void;
}
type IngestRef = SourceObject & { uploadETag?: string | undefined };
const notePayload = noteArtifactSchema.pick({ markdown: true }).strip();

function invalid(message: string) {
  return new AppError("VALIDATION_ERROR", message, 422);
}

function sourceFilter(tx: DbTransaction, ref: SourceObject) {
  return and(
    eq(sources.tenantId, tx.tenantId),
    eq(sources.notebookId, ref.notebookId),
    eq(sources.id, ref.sourceId),
  );
}

async function lockSource(tx: DbTransaction, ref: SourceObject) {
  const [row] = await tx
    .select()
    .from(sources)
    .where(sourceFilter(tx, ref))
    .for("update");
  return row;
}

async function lockNotebook(tx: DbTransaction, notebookId: string) {
  const [row] = await tx
    .select({ id: notebooks.id, userId: notebooks.userId })
    .from(notebooks)
    .where(
      and(eq(notebooks.tenantId, tx.tenantId), eq(notebooks.id, notebookId)),
    )
    .for("update");
  return row;
}

function uploadKind(type: Source["type"]): UploadKind | undefined {
  switch (type) {
    case "pdf":
    case "docx":
    case "audio":
    case "markdown":
      return type;
    default:
      return undefined;
  }
}

export function createIngestionHandlers(deps: Dependencies) {
  async function loadSource(ref: SourceObject) {
    return deps.withTenant(ref.tenantId, (tx) =>
      sourcesRepo.findById(tx, ref.notebookId, ref.sourceId),
    );
  }

  async function stage(
    ref: SourceObject,
    status: "scanning" | "parsing" | "indexing",
  ) {
    const changed = await deps.withTenant(ref.tenantId, async (tx) => {
      const row = await lockSource(tx, ref);
      if (!row || row.status === "ready" || row.status === "failed")
        return false;
      await sourcesRepo.update(tx, ref.notebookId, ref.sourceId, {
        status,
        processingStage: status,
        errorCode: null,
        errorMessage: null,
      });
      return true;
    });
    if (changed) await deps.publish(ref, status);
    return changed;
  }

  async function verify(
    ref: IngestRef,
    source: Source,
  ): Promise<ContentUpload | undefined> {
    const kind = uploadKind(source.type);
    if (
      source.storageKey === null &&
      !ref.uploadETag &&
      !["pdf", "docx", "audio"].includes(source.type)
    ) {
      return undefined;
    }
    if (
      !kind ||
      !ref.uploadETag ||
      source.byteSize === null ||
      source.storageKey !== sourceObjectKey("quarantine", ref)
    )
      throw invalid("Source upload metadata is incomplete.");
    const bytes = await deps.storage.readQuarantine(
      ref,
      ref.uploadETag,
      source.byteSize,
      MAX_UPLOAD_BYTES[kind],
    );
    const mime = await verifyUploadType(bytes, kind);
    await deps.malware(bytes);
    return { bytes, mime, kind };
  }

  async function parse(
    ref: SourceObject,
    source: Source,
    upload?: ContentUpload,
  ) {
    const title =
      scrubDocumentText(source.title).slice(0, 200) || "Untitled source";
    if (upload) {
      if (upload.kind === "pdf" || upload.kind === "docx") {
        return deps.document({ bytes: upload.bytes, kind: upload.kind, title });
      }
      if (upload.kind === "audio")
        return deps.audio(upload.bytes, upload.mime, title);
      return assembleDocument(
        title,
        markdownPassages(upload.bytes.toString("utf8")),
      );
    }
    if (source.type === "url" || source.type === "youtube") {
      if (!source.originalUrl) throw invalid("Source URL is missing.");
      return source.type === "url"
        ? deps.web(source.originalUrl, title)
        : deps.youtube(source.originalUrl, title);
    }
    let markdown = source.extractedMarkdown;
    if (!markdown && source.type === "note" && source.originArtifactId) {
      const artifactId = source.originArtifactId;
      const artifact = await deps.withTenant(ref.tenantId, (tx) =>
        artifactsRepo.findById(tx, ref.notebookId, artifactId),
      );
      const parsed = notePayload.safeParse(artifact?.payload);
      if (
        artifact?.type !== "note" ||
        artifact.status !== "ready" ||
        !parsed.success
      ) {
        throw invalid("Promoted note is unavailable.");
      }
      markdown = parsed.data.markdown;
    }
    if (
      (source.type !== "markdown" && source.type !== "note") ||
      !markdown ||
      Buffer.byteLength(markdown) > MAX_UPLOAD_BYTES.markdown
    )
      throw invalid("Source text is unavailable or too large.");
    return assembleDocument(title, markdownPassages(markdown));
  }

  async function ready(ref: SourceObject) {
    const source = await loadSource(ref);
    if (source?.status !== "ready") return;
    if (source.storageKey === sourceObjectKey("verified", ref))
      await deps.storage.deleteObject("quarantine", ref);
    await deps.enqueueSummary({
      tenantId: ref.tenantId,
      notebookId: ref.notebookId,
      sourceId: ref.sourceId,
    });
    await deps.publish(ref, "ready");
  }

  async function complete(
    ref: SourceObject,
    source: Source,
    upload: ContentUpload | undefined,
  ) {
    const document = await parse(ref, source, upload);
    const scanned = await scanDocumentSegments(document.segments, deps.scan);
    if (scanned.injectionRisk === "high")
      deps.audit("source.injection_quarantined", ref);
    if (scanned.segments.length === 0)
      throw invalid("Source contains no indexable text.");
    const safeTitle =
      scanned.injectionRisk === "high" ? source.title : document.title;
    const assembled = assembleDocument(
      scrubDocumentText(safeTitle).slice(0, 200) || "Untitled source",
      scanned.segments,
      document.pageCount,
      document.durationSeconds,
    );
    const chunks = chunkDocument(assembled.markdown, assembled.segments);
    if (!chunks.length) throw invalid("Source contains no indexable text.");
    if (!(await stage(ref, "indexing"))) return;
    await deps.withTenant(ref.tenantId, (tx) =>
      requireTokenQuota(tx, deps.counters),
    );
    const embedding = await deps.embed(
      chunks
        .filter(({ quarantined }) => !quarantined)
        .map(({ embeddingText }) => embeddingText),
    );
    const duration =
      assembled.durationSeconds === null
        ? null
        : Math.ceil(assembled.durationSeconds);
    await deps.withTenant(ref.tenantId, async (tx) => {
      const notebook = await lockNotebook(tx, ref.notebookId);
      if (!notebook) return;
      const current = await lockSource(tx, ref);
      if (!current || current.status === "ready" || current.status === "failed")
        return;
      const storageKey = upload
        ? await deps.storage.storeVerified(ref, upload.bytes, upload.mime)
        : null;
      let vectorIndex = 0;
      await chunksRepo.replace(
        tx,
        ref.notebookId,
        ref.sourceId,
        chunks.map((chunk) => {
          const vector = chunk.quarantined
            ? null
            : embedding.vectors[vectorIndex++];
          if (vector === undefined)
            throw new AppError(
              "PROVIDER_UNAVAILABLE",
              "Source embedding results are incomplete.",
              503,
            );
          return {
            content: chunk.text,
            headingPath: chunk.headingPath,
            tokenCount: chunk.tokenCount,
            startChar: chunk.startChar,
            endChar: chunk.endChar,
            pageNumber: chunk.pageNumber,
            bbox: chunk.bbox,
            timestampStart:
              chunk.timestampStart === null
                ? null
                : Math.floor(chunk.timestampStart),
            timestampEnd:
              chunk.timestampEnd === null
                ? null
                : Math.ceil(chunk.timestampEnd),
            quarantined: chunk.quarantined,
            embedding: vector,
          };
        }),
      );
      await sourcesRepo.update(tx, ref.notebookId, ref.sourceId, {
        status: "ready",
        processingStage: null,
        storageKey,
        mimeType: upload?.mime ?? null,
        title: assembled.title,
        pageCount: assembled.pageCount,
        durationSeconds: duration,
        injectionRisk: scanned.injectionRisk,
        tokenCount: countTokens(assembled.markdown),
        contentHash: createHash("sha256")
          .update(upload?.bytes ?? assembled.markdown)
          .digest("hex"),
        extractedMarkdown: assembled.markdown,
        errorCode: null,
        errorMessage: null,
      });
      await tx
        .update(notebooks)
        .set({
          totalTokens: sql`(SELECT coalesce(sum(${sources.tokenCount}),0)::integer FROM ${sources}
          WHERE ${sources.tenantId}=${tx.tenantId} AND ${sources.notebookId}=${ref.notebookId}
          AND ${sources.status}='ready')`,
          updatedAt: sql`now()`,
        })
        .where(
          and(
            eq(notebooks.tenantId, tx.tenantId),
            eq(notebooks.id, ref.notebookId),
          ),
        );
      await tx
        .delete(contextCaches)
        .where(
          and(
            eq(contextCaches.tenantId, tx.tenantId),
            eq(contextCaches.notebookId, ref.notebookId),
          ),
        );
      await usageRepo.record(tx, {
        notebookId: ref.notebookId,
        userId: notebook.userId,
        operation: "embedding",
        provider: embedding.provider,
        model: embedding.modelId,
        inputTokens: embedding.inputTokens,
        outputTokens: embedding.outputTokens,
        audioSeconds:
          source.type === "audio" || source.type === "youtube"
            ? (duration ?? 0)
            : 0,
      });
    });
    await deps.counters?.refresh(ref.tenantId);
  }

  return {
    async ingest(ref: IngestRef) {
      const source = await loadSource(ref);
      if (
        !source ||
        source.status === "failed" ||
        source.status === "pending_upload"
      )
        return;
      if (source.status !== "ready") {
        if (!(await stage(ref, "scanning"))) return;
        const upload = await verify(ref, source);
        if (!(await stage(ref, "parsing"))) return;
        await complete(ref, source, upload);
      }
      await ready(ref);
    },
    async fail(ref: SourceObject, error: AppError) {
      const changed = await deps.withTenant(ref.tenantId, async (tx) => {
        if (!(await lockNotebook(tx, ref.notebookId))) return false;
        const row = await lockSource(tx, ref);
        if (!row || row.status === "ready" || row.status === "pending_upload")
          return false;
        if (row.storageKey === sourceObjectKey("quarantine", ref)) {
          if (error.code === "MALWARE_DETECTED")
            await deps.storage.deleteObject("quarantine", ref);
          await deps.storage.deleteObject("verified", ref);
        }
        await sourcesRepo.update(tx, ref.notebookId, ref.sourceId, {
          status: "failed",
          processingStage: null,
          errorCode: error.code,
          errorMessage: error.message,
          ...(error.code === "GUARDRAIL_BLOCKED" && { injectionRisk: "high" }),
        });
        return true;
      });
      if (changed) {
        if (
          error.code === "MALWARE_DETECTED" ||
          error.code === "GUARDRAIL_BLOCKED"
        )
          deps.audit(error.code, ref);
        await deps.publish(ref, "failed");
      }
    },
    async summarize(ref: SourceObject) {
      const source = await loadSource(ref);
      if (
        source?.status !== "ready" ||
        source.summary ||
        !source.extractedMarkdown
      )
        return;
      try {
        await deps.withTenant(ref.tenantId, (tx) =>
          requireTokenQuota(tx, deps.counters),
        );
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== "QUOTA_EXCEEDED")
          throw error;
        deps.audit("source.summary_quota_reached", ref);
        return;
      }
      const result = await deps.summarize(source.extractedMarkdown);
      const summary = scrubDocumentText(result.summary.summary);
      const suggestedQuestions =
        result.summary.suggestedQuestions.map(scrubDocumentText);
      if (!summary || suggestedQuestions.some((question) => !question)) {
        throw new AppError(
          "PROVIDER_UNAVAILABLE",
          "Source summary contained no usable text.",
          503,
        );
      }
      await deps.withTenant(ref.tenantId, async (tx) => {
        const notebook = await lockNotebook(tx, ref.notebookId);
        if (!notebook) return;
        const current = await lockSource(tx, ref);
        if (
          current?.status !== "ready" ||
          current.summary ||
          current.contentHash !== source.contentHash
        )
          return;
        await sourcesRepo.update(tx, ref.notebookId, ref.sourceId, {
          summary,
          suggestedQuestions,
        });
        await usageRepo.record(tx, {
          notebookId: ref.notebookId,
          userId: notebook.userId,
          operation: "summary",
          provider: result.provider,
          model: result.modelId,
          inputTokens: result.inputTokens,
          outputTokens: result.outputTokens,
        });
      });
      await deps.counters?.refresh(ref.tenantId);
      await deps.publish(ref, "ready");
    },
    async purge(ref: Pick<SourceObject, "tenantId" | "notebookId">) {
      const notebook = await deps.withTenant(ref.tenantId, (tx) =>
        notebooksRepo.findById(tx, ref.notebookId),
      );
      if (!notebook) await deps.storage.purgeNotebook(ref);
    },
  };
}
