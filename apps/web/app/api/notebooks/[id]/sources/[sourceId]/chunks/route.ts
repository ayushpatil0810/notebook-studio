import { sourceChunks, sourcesRepo, withTenant } from "@repo/db";
import { AppError } from "@repo/shared/errors";
import { handleApi } from "@web/server/api";
import { parseInput } from "@web/server/api-input";
import { sourceRef, type SourceContext } from "@web/server/sources";
import { and, asc, eq, gte, lt } from "drizzle-orm";
import { z } from "zod";

const pageSize = 24;
const paramsSchema = z.object({
  page: z.coerce.number().int().min(1).max(100_000),
  code: z
    .string()
    .regex(/^S[1-9]\d*-C[1-9]\d*$/u)
    .max(32)
    .nullable(),
});

export function GET(request: Request, context: SourceContext) {
  return handleApi(request, "sources.chunks", async ({ tenantId }) => {
    const ref = await sourceRef(context, tenantId);
    const params = new URL(request.url).searchParams;
    const input = parseInput(paramsSchema, {
      page: params.get("page") ?? "1",
      code: params.get("code"),
    });
    const result = await withTenant(tenantId, async (tx) => {
      const source = await sourcesRepo.findById(
        tx,
        ref.notebookId,
        ref.sourceId,
      );
      if (source?.status !== "ready")
        throw new AppError(
          "NOT_FOUND",
          "Source passages are unavailable.",
          404,
        );
      const filter = and(
        eq(sourceChunks.tenantId, tx.tenantId),
        eq(sourceChunks.notebookId, ref.notebookId),
        eq(sourceChunks.sourceId, ref.sourceId),
        eq(sourceChunks.quarantined, false),
      );
      let page = input.page;
      if (input.code) {
        const [target] = await tx
          .select({ index: sourceChunks.chunkIndex })
          .from(sourceChunks)
          .where(and(filter, eq(sourceChunks.chunkCode, input.code)));
        if (!target)
          throw new AppError(
            "NOT_FOUND",
            "This cited passage is unavailable.",
            404,
          );
        page = Math.floor(target.index / pageSize) + 1;
      }
      const [next] = await tx
        .select({ id: sourceChunks.id })
        .from(sourceChunks)
        .where(and(filter, gte(sourceChunks.chunkIndex, page * pageSize)))
        .orderBy(asc(sourceChunks.chunkIndex))
        .limit(1);
      const rows = await tx
        .select({
          chunkId: sourceChunks.id,
          chunkCode: sourceChunks.chunkCode,
          sourceId: sourceChunks.sourceId,
          content: sourceChunks.content,
          headingPath: sourceChunks.headingPath,
          pageNumber: sourceChunks.pageNumber,
          startChar: sourceChunks.startChar,
          endChar: sourceChunks.endChar,
          timestampStart: sourceChunks.timestampStart,
          timestampEnd: sourceChunks.timestampEnd,
          bbox: sourceChunks.bbox,
        })
        .from(sourceChunks)
        .where(
          and(
            filter,
            gte(sourceChunks.chunkIndex, (page - 1) * pageSize),
            lt(sourceChunks.chunkIndex, page * pageSize),
          ),
        )
        .orderBy(asc(sourceChunks.chunkIndex));
      return {
        page,
        hasNext: Boolean(next),
        chunks: rows.map((row) => ({
          ...row,
          sourceTitle: source.title,
          excerpt: row.content.slice(0, 200),
        })),
      };
    });
    return Response.json(result);
  });
}
