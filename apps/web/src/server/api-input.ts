import { AppError } from "@repo/shared/errors";
import type { z } from "zod";

const MAX_JSON_BYTES = 32 * 1024;

export function parseInput<T>(schema: z.ZodType<T>, value: unknown): T {
  const result = schema.safeParse(value);
  if (!result.success) {
    throw new AppError("VALIDATION_ERROR", "Invalid request data.", 400, {
      fields: result.error.issues.map((issue) => issue.path.join(".")),
    });
  }
  return result.data;
}

export async function readJson<T>(
  request: Request,
  schema: z.ZodType<T>,
  maxBytes = MAX_JSON_BYTES,
): Promise<T> {
  if (
    request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase() !==
    "application/json"
  ) {
    throw new AppError(
      "VALIDATION_ERROR",
      "Use application/json for the request body.",
      415,
    );
  }
  const reader = request.body?.getReader();
  if (!reader)
    throw new AppError("VALIDATION_ERROR", "Provide a JSON request body.", 400);

  let json = "";
  let total = 0;
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    for (;;) {
      const chunk = await reader.read();
      if (chunk.done) break;
      total += chunk.value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        throw new AppError(
          "VALIDATION_ERROR",
          "Request body is too large.",
          413,
        );
      }
      json += decoder.decode(chunk.value, { stream: true });
    }
    return parseInput(schema, JSON.parse(json + decoder.decode()));
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError(
      "VALIDATION_ERROR",
      "Request body must be valid JSON.",
      400,
    );
  } finally {
    reader.releaseLock();
  }
}
