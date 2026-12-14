import {
  CopyObjectCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  PutObjectCommand,
  S3Client,
  S3ServiceException,
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";
import { AppError } from "@repo/shared/errors";
import { sourceObjectKey, type SourceObject } from "@repo/shared/ingestion";
import { artifactAudioKey, type ArtifactRef } from "@repo/shared/studio-job";
import { webEnv } from "./env";

const UPLOAD_SECONDS = 600;
const READ_SECONDS = 300;
const AUDIO_READ_SECONDS = 900;

function createStorage() {
  const env = webEnv();
  const bucket = env.S3_BUCKET;
  const client = new S3Client({
    region: env.S3_REGION,
    ...(env.S3_ENDPOINT ? { endpoint: env.S3_ENDPOINT } : {}),
    forcePathStyle: env.S3_FORCE_PATH_STYLE,
    requestChecksumCalculation: "WHEN_REQUIRED",
    maxAttempts: 2,
    requestHandler: {
      connectionTimeout: 4_000,
      requestTimeout: 8_000,
      throwOnRequestTimeout: true,
    },
    credentials: {
      accessKeyId: env.S3_ACCESS_KEY_ID,
      secretAccessKey: env.S3_SECRET_ACCESS_KEY,
    },
  });

  return {
    async presignQuarantineUpload(source: SourceObject, byteSize: number) {
      const signingDate = new Date();
      const url = await getSignedUrl(
        client,
        new PutObjectCommand({
          Bucket: bucket,
          Key: sourceObjectKey("quarantine", source),
          ContentLength: byteSize,
        }),
        {
          expiresIn: UPLOAD_SECONDS,
          signingDate,
          signableHeaders: new Set(["content-length"]),
        },
      );
      return {
        url,
        expiresAt: new Date(
          signingDate.valueOf() + UPLOAD_SECONDS * 1000,
        ).toISOString(),
      };
    },

    async inspectQuarantine(source: SourceObject) {
      try {
        const info = await client.send(
          new HeadObjectCommand({
            Bucket: bucket,
            Key: sourceObjectKey("quarantine", source),
          }),
        );
        if (!info.ETag || info.ContentLength === undefined) {
          throw new AppError(
            "PROVIDER_UNAVAILABLE",
            "Storage metadata is temporarily unavailable.",
            503,
          );
        }
        return { etag: info.ETag, byteSize: info.ContentLength };
      } catch (error) {
        if (
          error instanceof S3ServiceException &&
          error.$metadata.httpStatusCode === 404
        )
          return undefined;
        throw new AppError(
          "PROVIDER_UNAVAILABLE",
          "Storage is temporarily unavailable.",
          503,
        );
      }
    },

    // Called after verification. The source ETag binds the copy to the inspected object.
    async copyQuarantineToVerified(
      source: SourceObject,
      etag: string,
      verifiedMimeType: string,
    ) {
      const copySource = [
        bucket,
        ...sourceObjectKey("quarantine", source).split("/"),
      ]
        .map(encodeURIComponent)
        .join("/");
      await client.send(
        new CopyObjectCommand({
          Bucket: bucket,
          Key: sourceObjectKey("verified", source),
          CopySource: copySource,
          CopySourceIfMatch: etag,
          MetadataDirective: "REPLACE",
          ContentType: verifiedMimeType,
        }),
      );
    },

    async presignReadUrl(source: SourceObject) {
      const signingDate = new Date();
      const url = await getSignedUrl(
        client,
        new GetObjectCommand({
          Bucket: bucket,
          Key: sourceObjectKey("verified", source),
          ResponseContentDisposition: "attachment",
        }),
        { expiresIn: READ_SECONDS, signingDate },
      );
      return {
        url,
        expiresAt: new Date(
          signingDate.valueOf() + READ_SECONDS * 1000,
        ).toISOString(),
      };
    },

    async deleteObject(stage: "quarantine" | "verified", source: SourceObject) {
      await client.send(
        new DeleteObjectCommand({
          Bucket: bucket,
          Key: sourceObjectKey(stage, source),
        }),
      );
    },
    async presignArtifactAudio(ref: ArtifactRef) {
      const signingDate = new Date();
      const sign = (download: boolean) =>
        getSignedUrl(
          client,
          new GetObjectCommand({
            Bucket: bucket,
            Key: artifactAudioKey(ref),
            ResponseContentType: "audio/mpeg",
            ...(download
              ? {
                  ResponseContentDisposition:
                    'attachment; filename="audio-overview.mp3"',
                }
              : {}),
          }),
          { expiresIn: AUDIO_READ_SECONDS, signingDate },
        );
      const [url, downloadUrl] = await Promise.all([sign(false), sign(true)]);
      return {
        url,
        downloadUrl,
        expiresAt: new Date(
          signingDate.valueOf() + AUDIO_READ_SECONDS * 1000,
        ).toISOString(),
      };
    },
    async deleteArtifactAudio(ref: ArtifactRef) {
      await client.send(
        new DeleteObjectCommand({ Bucket: bucket, Key: artifactAudioKey(ref) }),
      );
    },
  };
}

let storage: ReturnType<typeof createStorage> | undefined;

export function objectStorage() {
  storage ??= createStorage();
  return storage;
}
