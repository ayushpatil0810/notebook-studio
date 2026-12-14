export class WorkspaceRequestError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const headers = new Headers(init?.headers);
  if (typeof init?.body === "string")
    headers.set("content-type", "application/json");
  const response = await fetch(path, { ...init, headers, cache: "no-store" });
  if (!response.ok) {
    const result: unknown = await response.json().catch(() => null);
    const detail =
      result && typeof result === "object" && "error" in result
        ? result.error
        : result;
    const message =
      detail &&
      typeof detail === "object" &&
      "message" in detail &&
      typeof detail.message === "string"
        ? detail.message
        : "The request could not be completed. Try again.";
    throw new WorkspaceRequestError(response.status, message);
  }
  return response.status === 204
    ? (undefined as T)
    : ((await response.json()) as T);
}

export function notebookUrl(id: string) {
  return `/api/notebooks/${encodeURIComponent(id)}`;
}

export function messageFor(error: unknown) {
  return error instanceof WorkspaceRequestError
    ? error.message
    : "Something went wrong. Try again.";
}
