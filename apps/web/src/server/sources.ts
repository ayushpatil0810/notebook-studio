import {
  dispatchRepo,
  sources,
  sourcesRepo,
  requireTokenQuota,
  withTenant,
  type DbTransaction,
} from "@repo/db";
import type { SourceObject } from "@repo/shared/ingestion";
import { and, eq } from "drizzle-orm";
import { parseInput } from "./api-input";
import { deliverDispatch, dispatchKey } from "./dispatch";
import { requireNotebook, routeUuid } from "./notebooks";
import { monthlyUsage } from "./monthly-usage";

export function requireSourceQuota(tx: DbTransaction) {
  return requireTokenQuota(tx, monthlyUsage());
}

type InlineSource = { title: string } & (
  | { type: "url" | "youtube"; originalUrl: string }
  | { type: "markdown"; markdown: string }
);

export async function enqueueInlineSource(
  tenantId: string,
  notebookId: string,
  input: InlineSource,
) {
  const { sourceId, key } = await withTenant(tenantId, async (tx) => {
    await requireNotebook(tx, notebookId);
    await requireSourceQuota(tx);
    const { id: sourceId } = await sourcesRepo.create(tx, notebookId, {
      type: input.type,
      title: input.title,
      ...("originalUrl" in input && { originalUrl: input.originalUrl }),
    });
    await sourcesRepo.update(tx, notebookId, sourceId, {
      status: "queued",
      ...("markdown" in input && { extractedMarkdown: input.markdown }),
    });
    const key = dispatchKey("ingest-source", sourceId);
    await dispatchRepo.record(tx, key, {
      name: "ingest-source",
      data: { tenantId, notebookId, sourceId },
    });
    return { sourceId, key };
  });
  await deliverDispatch(tenantId, notebookId, key);
  return Response.json({ sourceId, status: "queued" }, { status: 202 });
}

export type SourceContext = {
  params: Promise<{ id: string; sourceId: string }>;
};

export async function sourceRef(
  { params }: SourceContext,
  tenantId: string,
): Promise<SourceObject> {
  const { id, sourceId } = await params;
  return {
    tenantId,
    notebookId: parseInput(routeUuid, id),
    sourceId: parseInput(routeUuid, sourceId),
  };
}

export async function lockSource(
  tx: DbTransaction,
  { notebookId, sourceId }: SourceObject,
) {
  const [source] = await tx
    .select()
    .from(sources)
    .where(
      and(
        eq(sources.tenantId, tx.tenantId),
        eq(sources.notebookId, notebookId),
        eq(sources.id, sourceId),
      ),
    )
    .for("update");
  return source;
}
