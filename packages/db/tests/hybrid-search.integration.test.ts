import { sql } from "drizzle-orm";
import { expect, test } from "vitest";
import { hybridSearchChunks } from "../src/hybrid-search.js";
import { chunksRepo } from "../src/repositories/chunks.js";
import { notebooksRepo } from "../src/repositories/notebooks.js";
import { sourcesRepo } from "../src/repositories/sources.js";
import { EMBEDDING_DIMENSIONS } from "../src/schema.js";
import { repositoryFixtures } from "./repository-fixtures.js";

const { withTenant, tenantA, tenantB, notebookA, notebookB, runtime } =
  repositoryFixtures();
const embedding = Array.from({ length: EMBEDDING_DIMENSIONS }, (_, index) =>
  index === 0 ? 1 : 0,
);

test("fuses vector and keyword hits and filters inactive, quarantined, and foreign chunks", async () => {
  const activeSourceId = await withTenant(tenantA, async (tx) => {
    const active = await sourcesRepo.create(tx, notebookA, {
      type: "markdown",
      title: "Active source",
    });
    await chunksRepo.replace(tx, notebookA, active.id, [
      {
        content: "mutex combined",
        tokenCount: 2,
        embedding,
        pageNumber: 2,
        startChar: 4,
        endChar: 18,
      },
      { content: "mutex lexical", tokenCount: 2 },
      { content: "semantic only", tokenCount: 2, embedding },
      {
        content: "mutex quarantined",
        tokenCount: 2,
        embedding,
        quarantined: true,
      },
    ]);
    const inactive = await sourcesRepo.create(tx, notebookA, {
      type: "markdown",
      title: "Inactive source",
    });
    await chunksRepo.replace(tx, notebookA, inactive.id, [
      { content: "mutex inactive", tokenCount: 2, embedding },
    ]);
    return active.id;
  });

  const otherNotebookSource = await withTenant(tenantA, async (tx) => {
    const notebook = await notebooksRepo.create(tx, {
      userId: "fixture-user",
      title: "Other notebook",
    });
    const source = await sourcesRepo.create(tx, notebook.id, {
      type: "markdown",
      title: "Other notebook",
    });
    await chunksRepo.replace(tx, notebook.id, source.id, [
      { content: "mutex other notebook", tokenCount: 3, embedding },
    ]);
    return source.id;
  });

  const foreignSource = await withTenant(tenantB, async (tx) => {
    const source = await sourcesRepo.create(tx, notebookB, {
      type: "markdown",
      title: "Foreign source",
    });
    await chunksRepo.replace(tx, notebookB, source.id, [
      { content: "mutex foreign", tokenCount: 2, embedding },
    ]);
    return source.id;
  });

  const hits = await withTenant(tenantA, async (tx) => {
    const result = await hybridSearchChunks(tx, {
      notebookId: notebookA,
      activeSourceIds: [activeSourceId, otherNotebookSource, foreignSource],
      query: "mutex",
      embedding,
    });
    const [setting] = await tx.execute<{ mode: string }>(
      sql`SELECT current_setting('hnsw.iterative_scan') AS mode`,
    );
    expect(setting?.mode).toBe("strict_order");
    return result;
  });
  expect(hits.map(({ content }) => content).sort()).toEqual([
    "mutex combined",
    "mutex lexical",
    "semantic only",
  ]);
  expect(hits[0]).toMatchObject({
    content: "mutex combined",
    sourceId: activeSourceId,
    sourceTitle: "Active source",
    chunkCode: "S1-C1",
    pageNumber: 2,
    startChar: 4,
    endChar: 18,
  });
  expect(hits[0]?.rrfScore).toBeGreaterThan(0.03);
  await expect(
    withTenant(tenantA, (tx) =>
      hybridSearchChunks(tx, {
        notebookId: notebookB,
        activeSourceIds: [foreignSource],
        query: "mutex",
        embedding,
      }),
    ),
  ).resolves.toEqual([]);
});

test("handles an empty source selection and rejects invalid query vectors", async () => {
  await expect(
    withTenant(tenantA, (tx) =>
      hybridSearchChunks(tx, {
        notebookId: notebookA,
        activeSourceIds: [],
        query: "",
        embedding,
      }),
    ),
  ).resolves.toEqual([]);
  await expect(
    withTenant(tenantA, (tx) =>
      hybridSearchChunks(tx, {
        notebookId: notebookA,
        activeSourceIds: [],
        query: "mutex",
        embedding: [1],
      }),
    ),
  ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
});

test("migrations install the cosine HNSW and full-text GIN indexes", async () => {
  const indexes = await runtime`SELECT indexname, indexdef FROM pg_indexes
    WHERE schemaname = 'public' AND tablename = 'source_chunks'
      AND indexname IN ('chunks_embedding_hnsw_idx', 'chunks_fts_gin_idx')`;
  expect(
    indexes.find(({ indexname }) => indexname === "chunks_embedding_hnsw_idx")
      ?.indexdef,
  ).toMatch(/USING hnsw \(embedding vector_cosine_ops\)/);
  expect(
    indexes.find(({ indexname }) => indexname === "chunks_fts_gin_idx")
      ?.indexdef,
  ).toMatch(/USING gin \(fts\)/);
});
