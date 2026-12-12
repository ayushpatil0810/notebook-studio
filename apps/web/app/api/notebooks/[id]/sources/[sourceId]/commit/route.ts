import { dispatchRepo, sourcesRepo, withTenant } from "@repo/db";
import { AppError } from "@repo/shared/errors";
import { sourceObjectKey } from "@repo/shared/ingestion";
import { handleApi } from "@web/server/api.js";
import { readJson } from "@web/server/api-input.js";
import { deliverDispatch, dispatchKey } from "@web/server/dispatch.js";
import {
  lockSource,
  sourceRef,
  type SourceContext,
} from "@web/server/sources.js";
import { objectStorage } from "@web/server/storage.js";
import { z } from "zod";

export function POST(request: Request, context: SourceContext) {
  return handleApi(request, "sources.commit", async ({ tenantId }) => {
    await readJson(request, z.object({}).strict());
    const ref = await sourceRef(context, tenantId);
    const key = dispatchKey("ingest-source", ref.sourceId);
    await withTenant(tenantId, async (tx) => {
      const source = await lockSource(tx, ref);
      if (!source) throw new AppError("NOT_FOUND", "Source not found.", 404);
      if (await dispatchRepo.get(tx, key)) return;
      if (
        source.status !== "pending_upload" ||
        source.byteSize === null ||
        source.storageKey !== sourceObjectKey("quarantine", ref)
      ) {
        throw new AppError(
          "VALIDATION_ERROR",
          "Source is not awaiting a file upload.",
          409,
        );
      }
      const object = await objectStorage().inspectQuarantine(ref);
      if (!object || object.byteSize !== source.byteSize) {
        throw new AppError(
          "VALIDATION_ERROR",
          "The complete upload is not available in quarantine.",
          409,
        );
      }

      await sourcesRepo.update(tx, ref.notebookId, ref.sourceId, {
        status: "queued",
      });
      await dispatchRepo.record(tx, key, {
        name: "ingest-source",
        data: { ...ref, uploadETag: object.etag },
      });
    });
    await deliverDispatch(tenantId, ref.notebookId, key);
    return Response.json(
      { sourceId: ref.sourceId, status: "queued" },
      { status: 202 },
    );
  });
}
