import { handleApi } from "@web/server/api";
import { readJson } from "@web/server/api-input";
import { notebookId, type NotebookContext } from "@web/server/notebooks";
import { enqueueInlineSource } from "@web/server/sources";
import { z } from "zod";

const input = z
  .object({
    type: z.enum(["url", "youtube"]),
    title: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .refine((title) => !title.includes("\u0000"))
      .optional(),
    url: z
      .string()
      .trim()
      .max(2048)
      .url()
      .refine((value) => {
        const url = URL.parse(value);
        return (
          url?.protocol === "https:" &&
          !url.username &&
          !url.password &&
          !url.port
        );
      }),
  })
  .strict();

export function POST(request: Request, context: NotebookContext) {
  return handleApi(request, "sources.url", async ({ tenantId }) => {
    const id = await notebookId(context);
    const data = await readJson(request, input);
    const url = new URL(data.url);
    url.hash = "";
    return enqueueInlineSource(tenantId, id, {
      type: data.type,
      title: data.title ?? url.hostname,
      originalUrl: url.href,
    });
  });
}
