import {
  artifactsRepo,
  dispatchRepo,
  notebooksRepo,
  sourcesRepo,
  withTenant,
} from "@repo/db";
import { AppError } from "@repo/shared/errors";
import { handleApi } from "@web/server/api";
import { readJson } from "@web/server/api-input";
import { publicArtifact } from "@web/server/artifacts";
import { webEnv } from "@web/server/env";
import { deliverDispatch, dispatchKey } from "@web/server/dispatch";
import {
  notebookId,
  notebookUpdate,
  publicNotebook,
  requireNotebook,
  type NotebookContext,
} from "@web/server/notebooks";

export function GET(request: Request, context: NotebookContext) {
  return handleApi(request, "notebooks.detail", async ({ tenantId }) => {
    const id = await notebookId(context);
    const detail = await withTenant(tenantId, async (tx) => {
      const notebook = await requireNotebook(tx, id);
      const sources = await sourcesRepo.list(tx, id);
      const artifacts = await artifactsRepo.list(tx, id);
      return {
        notebook: publicNotebook(notebook),
        tokenThreshold: webEnv().LONG_CONTEXT_TOKEN_THRESHOLD,
        sources: sources.map(
          ({
            id,
            type,
            title,
            status,
            sourceOrdinal,
            pageCount,
            durationSeconds,
            tokenCount,
            errorCode,
            originalUrl,
            suggestedQuestions,
          }) => ({
            id,
            type,
            title,
            status,
            sourceOrdinal,
            pageCount,
            durationSeconds,
            tokenCount,
            errorCode,
            originalUrl,
            suggestedQuestions,
          }),
        ),
        artifacts: artifacts.map(publicArtifact),
      };
    });
    return Response.json(detail);
  });
}

export function PATCH(request: Request, context: NotebookContext) {
  return handleApi(request, "notebooks.update", async ({ tenantId }) => {
    const id = await notebookId(context);
    const input = await readJson(request, notebookUpdate);
    const notebook = await withTenant(tenantId, (tx) =>
      notebooksRepo.update(tx, id, {
        ...(input.title === undefined ? {} : { title: input.title }),
        ...(input.description === undefined
          ? {}
          : { description: input.description }),
      }),
    );
    if (!notebook) throw new AppError("NOT_FOUND", "Notebook not found.", 404);
    return Response.json({ notebook: publicNotebook(notebook) });
  });
}

export function DELETE(request: Request, context: NotebookContext) {
  return handleApi(request, "notebooks.delete", async ({ tenantId }) => {
    const id = await notebookId(context);
    const key = dispatchKey("purge-notebook", id);
    await withTenant(tenantId, async (tx) => {
      const removed = await notebooksRepo.remove(tx, id);
      if (removed)
        await dispatchRepo.record(tx, key, {
          name: "purge-notebook",
          data: { tenantId, notebookId: id },
        });
    });
    await deliverDispatch(tenantId, id, key);
    return new Response(null, { status: 204 });
  });
}
