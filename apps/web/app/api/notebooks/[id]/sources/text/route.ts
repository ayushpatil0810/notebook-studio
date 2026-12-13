import { handleApi } from "@web/server/api";
import { readJson } from "@web/server/api-input";
import { notebookId, type NotebookContext } from "@web/server/notebooks";
import { enqueueInlineSource } from "@web/server/sources";
import { z } from "zod";

const maxCharacters = 500_000;
const maxJsonBytes = maxCharacters * 6 + 8192;
const input = z
  .object({
    title: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine((title) => !title.includes("\u0000")),
    content: z
      .string()
      .min(1)
      .max(maxCharacters)
      .refine(
        (content) => !content.includes("\u0000") && content.trim().length > 0,
      ),
  })
  .strict();

export function POST(request: Request, context: NotebookContext) {
  return handleApi(request, "sources.text", async ({ tenantId }) => {
    const id = await notebookId(context);
    const { title, content } = await readJson(request, input, maxJsonBytes);
    return enqueueInlineSource(tenantId, id, {
      type: "markdown",
      title,
      markdown: content,
    });
  });
}
