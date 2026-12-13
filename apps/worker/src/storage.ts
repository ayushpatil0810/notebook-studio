import {
  DeleteObjectCommand,
  DeleteObjectsCommand,
  GetObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import type { Env } from "@repo/shared/env";
import { AppError } from "@repo/shared/errors";
import { sourceObjectKey, type SourceObject } from "@repo/shared/ingestion";
import { artifactAudioKey, type ArtifactRef } from "@repo/shared/studio-job";

type Stage = "quarantine" | "verified";

function storageUnavailable() {
  return new AppError(
    "PROVIDER_UNAVAILABLE",
    "Ingestion storage is unavailable.",
    503,
  );
}

export function createIngestionStorage(env: Env) {
  const Bucket = env.S3_BUCKET;
  const client = new S3Client({
    region: env.S3_REGION,
    ...(env.S3_ENDPOINT && { endpoint: env.S3_ENDPOINT }),
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    },
    requestChecksumCalculation: "WHEN_REQUIRED",
    maxAttempts: 2,
    requestHandler: {
      connectionTimeout: 5_000,
      requestTimeout: 120_000,
      throwOnRequestTimeout: true,
    },
  });

  return {
    async storeArtifactAudio(ref: ArtifactRef, bytes: Buffer) {
      try {
        await client.send(
          new PutObjectCommand({
            Bucket,
            Key: artifactAudioKey(ref),
            Body: bytes,
            ContentType: "audio/mpeg",
            ContentLength: bytes.length,
          }),
        );
      } catch {
        throw storageUnavailable();
      }
    },
    async readQuarantine(
      ref: SourceObject,
      etag: string,
      expectedBytes: number,
      maxBytes: number,
    ) {
      if (
        expectedBytes < 1 ||
        expectedBytes > maxBytes ||
        !/^"[^"\r\n]+"$/u.test(etag)
      ) {
        throw new AppError("VALIDATION_ERROR", "Invalid upload metadata.", 422);
      }
      try {
        const result = await client.send(
          new GetObjectCommand({
            Bucket,
            Key: sourceObjectKey("quarantine", ref),
            IfMatch: etag,
          }),
        );
        const body = result.Body;
        if (!body || !(Symbol.asyncIterator in body))
          throw storageUnavailable();
        if (result.ContentLength !== expectedBytes || result.ETag !== etag) {
          if ("destroy" in body && typeof body.destroy === "function")
            body.destroy();
          throw new AppError(
            "VALIDATION_ERROR",
            "The committed upload has changed.",
            422,
          );
        }
        const chunks: Buffer[] = [];
        let length = 0;
        for await (const chunk of body) {
          if (!Buffer.isBuffer(chunk)) throw storageUnavailable();
          length += chunk.length;
          if (length > expectedBytes)
            throw new AppError(
              "VALIDATION_ERROR",
              "The committed upload has changed.",
              422,
            );
          chunks.push(chunk);
        }
        if (length !== expectedBytes) throw storageUnavailable();
        return Buffer.concat(chunks, length);
      } catch (error) {
        if (error instanceof AppError) throw error;
        if (
          error instanceof S3ServiceException &&
          (error.$metadata.httpStatusCode === 412 ||
            error.$metadata.httpStatusCode === 404)
        ) {
          throw new AppError(
            "VALIDATION_ERROR",
            "The committed upload is unavailable or has changed.",
            422,
          );
        }
        throw storageUnavailable();
      }
    },
    async storeVerified(ref: SourceObject, bytes: Buffer, mime: string) {
      try {
        const key = sourceObjectKey("verified", ref);
        await client.send(
          new PutObjectCommand({
            Bucket,
            Key: key,
            Body: bytes,
            ContentLength: bytes.length,
            ContentType: mime,
          }),
        );
        return key;
      } catch {
        throw storageUnavailable();
      }
    },
    async deleteObject(stage: Stage, ref: SourceObject) {
      try {
        await client.send(
          new DeleteObjectCommand({ Bucket, Key: sourceObjectKey(stage, ref) }),
        );
      } catch {
        throw storageUnavailable();
      }
    },
    async purgeNotebook({
      tenantId,
      notebookId,
    }: Pick<SourceObject, "tenantId" | "notebookId">) {
      try {
        for (const stage of ["quarantine", "verified", "audio"]) {
          const Prefix = `${stage}/${tenantId}/${notebookId}/`;
          for (;;) {
            const listing = await client.send(
              new ListObjectsV2Command({ Bucket, Prefix, MaxKeys: 1000 }),
            );
            const Objects = (listing.Contents ?? []).flatMap(({ Key }) =>
              Key?.startsWith(Prefix) ? [{ Key }] : [],
            );
            if (Objects.length === 0) break;
            const result = await client.send(
              new DeleteObjectsCommand({
                Bucket,
                Delete: { Objects, Quiet: true },
              }),
            );
            if (result.Errors?.length) throw storageUnavailable();
          }
        }
      } catch {
        throw storageUnavailable();
      }
    },
    close: () => client.destroy(),
  };
}
