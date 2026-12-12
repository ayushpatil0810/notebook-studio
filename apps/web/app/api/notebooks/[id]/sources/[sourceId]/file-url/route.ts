import { sourcesRepo, withTenant } from "@repo/db";
import { AppError } from "@repo/shared/errors";
import { sourceObjectKey } from "@repo/shared/ingestion";
import { handleApi } from "@web/server/api.js";
import { sourceRef, type SourceContext } from "@web/server/sources.js";
import { objectStorage } from "@web/server/storage.js";

export function GET(request: Request, context: SourceContext) {
  return handleApi(request, "sources.file-url", async ({ tenantId }) => {
    const ref = await sourceRef(context, tenantId);
    const source = await withTenant(tenantId, (tx) =>
      sourcesRepo.findById(tx, ref.notebookId, ref.sourceId),
    );
    if (
      source?.status !== "ready" ||
      source.storageKey !== sourceObjectKey("verified", ref)
    ) {
      throw new AppError("NOT_FOUND", "Verified source file not found.", 404);
    }
    return Response.json(await objectStorage().presignReadUrl(ref));
  });
}
