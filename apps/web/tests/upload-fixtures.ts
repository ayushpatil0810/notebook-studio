import { POST as createNotebook } from "../app/api/notebooks/route.js";
import { POST as presign } from "../app/api/notebooks/[id]/sources/presign/route.js";
import { liveRequest } from "./live-fixtures.js";

export async function createUpload(headers: Headers, tenantId: string) {
  const created = await createNotebook(
    liveRequest("/api/notebooks", { title: "Upload fixture" }, headers),
  );
  if (!created.ok)
    throw new Error(`Fixture notebook failed with HTTP ${created.status}.`);
  const {
    notebook: { id },
  } = (await created.json()) as { notebook: { id: string } };
  const response = await presign(
    liveRequest(
      `/api/notebooks/${id}/sources/presign`,
      {
        filename: "fixture.md",
        byteSize: 4,
        type: "markdown",
      },
      headers,
    ),
    { params: Promise.resolve({ id }) },
  );
  if (!response.ok)
    throw new Error(`Fixture presign failed with HTTP ${response.status}.`);
  const { sourceId, uploadUrl } = (await response.json()) as {
    sourceId: string;
    uploadUrl: string;
  };
  return {
    ref: { tenantId, notebookId: id, sourceId },
    context: { params: Promise.resolve({ id, sourceId }) },
    path: `/api/notebooks/${id}/sources/${sourceId}`,
    uploadUrl,
  };
}
