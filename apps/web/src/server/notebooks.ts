import { notebooksRepo, type DbTransaction, type notebooks } from "@repo/db";
import { AppError } from "@repo/shared/errors";
import { z } from "zod";
import { parseInput } from "./api-input.js";

const title = z.string().trim().min(1).max(120);
const description = z.string().max(4_096).nullable();
export const notebookCreate = z
  .object({ title, description: description.optional() })
  .strict();
export const notebookUpdate = notebookCreate
  .partial()
  .refine((input) => Object.keys(input).length > 0);
export const routeUuid = z.uuid().transform((value) => value.toLowerCase());
export type NotebookContext = { params: Promise<{ id: string }> };

export async function notebookId({ params }: NotebookContext) {
  return parseInput(routeUuid, (await params).id);
}

export async function requireNotebook(tx: DbTransaction, id: string) {
  const notebook = await notebooksRepo.findById(tx, id);
  if (!notebook) throw new AppError("NOT_FOUND", "Notebook not found.", 404);
  return notebook;
}

export function publicNotebook({
  id,
  title,
  description,
  totalTokens,
  createdAt,
  updatedAt,
}: typeof notebooks.$inferSelect) {
  return { id, title, description, totalTokens, createdAt, updatedAt };
}
