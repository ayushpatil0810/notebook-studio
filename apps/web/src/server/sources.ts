import { sources, type DbTransaction } from "@repo/db";
import type { SourceObject } from "@repo/shared/ingestion";
import { and, eq } from "drizzle-orm";
import { parseInput } from "./api-input.js";
import { routeUuid } from "./notebooks.js";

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
