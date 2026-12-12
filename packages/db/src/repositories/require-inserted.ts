import { AppError } from "@repo/shared/errors";

export function requireInserted<T>([row]: readonly T[]): T {
  if (row === undefined)
    throw new AppError("INTERNAL_ERROR", "The insert did not return a row.");
  return row;
}
