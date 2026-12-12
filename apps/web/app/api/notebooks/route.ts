import { notebooksRepo, withTenant } from "@repo/db";
import { handleApi } from "@web/server/api.js";
import { readJson } from "@web/server/api-input.js";
import { notebookCreate, publicNotebook } from "@web/server/notebooks.js";

export function GET(request: Request) {
  return handleApi(request, "notebooks.list", async ({ tenantId, userId }) => {
    const notebooks = await withTenant(tenantId, (tx) =>
      notebooksRepo.list(tx, userId),
    );
    return Response.json({ notebooks: notebooks.map(publicNotebook) });
  });
}

export function POST(request: Request) {
  return handleApi(
    request,
    "notebooks.create",
    async ({ tenantId, userId }) => {
      const input = await readJson(request, notebookCreate);
      const notebook = await withTenant(tenantId, (tx) =>
        notebooksRepo.create(tx, {
          title: input.title,
          userId,
          ...(input.description === undefined
            ? {}
            : { description: input.description }),
        }),
      );
      return Response.json(
        { notebook: publicNotebook(notebook) },
        { status: 201 },
      );
    },
  );
}
