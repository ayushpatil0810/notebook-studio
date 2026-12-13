import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { AppError } from "@repo/shared/errors";
import ipaddr from "ipaddr.js";
import { fetch, ProxyAgent } from "undici";

const maxBytes = 15 * 1024 ** 2;
const maxRedirects = 3;
const redirectCodes = new Set([301, 302, 303, 307, 308]);
const globalIPv6 = ipaddr.IPv6.parse("2000::");

type Resolve = (host: string) => Promise<readonly { address: string }[]>;
type Transport = (url: URL, signal: AbortSignal) => Promise<ResponseLike>;
interface ResponseLike {
  status: number;
  headers: Pick<Headers, "get">;
  body: Pick<ReadableStream<Uint8Array>, "cancel" | "getReader"> | null;
}

function blocked() {
  return new AppError(
    "SSRF_BLOCKED",
    "Source URL is blocked by egress policy.",
    422,
  );
}

function publicAddress(input: string) {
  if (!ipaddr.isValid(input) || input.includes("%")) return false;
  const address = ipaddr.process(input);
  if (address.range() !== "unicast") return false;
  return address instanceof ipaddr.IPv4 || address.match(globalIPv6, 3);
}

async function resolveWithinDeadline(
  host: string,
  resolve: Resolve,
  signal: AbortSignal,
) {
  signal.throwIfAborted();
  let abort: (() => void) | undefined;
  const cancelled = new Promise<never>((_, reject) => {
    abort = () => reject(signal.reason);
    signal.addEventListener("abort", abort, { once: true });
  });
  try {
    return await Promise.race([resolve(host), cancelled]);
  } finally {
    if (abort) signal.removeEventListener("abort", abort);
  }
}

async function checkedUrl(
  raw: string | URL,
  resolve: Resolve,
  signal: AbortSignal,
  policy: { allowHttp?: boolean; allowHost?: (hostname: string) => boolean },
) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw blocked();
  }
  if (
    (url.protocol !== "https:" &&
      !(policy.allowHttp && url.protocol === "http:")) ||
    url.username ||
    url.password ||
    url.port
  )
    throw blocked();

  const host = url.hostname.replace(/^\[|\]$/gu, "").replace(/\.$/u, "");
  if (!host || (policy.allowHost && !policy.allowHost(host))) throw blocked();
  if (isIP(host)) {
    if (!publicAddress(host)) throw blocked();
  } else {
    if (
      !host.includes(".") ||
      /\.(?:localhost|local|internal|home\.arpa)$/iu.test(host)
    ) {
      throw blocked();
    }
    const addresses = await resolveWithinDeadline(host, resolve, signal);
    signal.throwIfAborted();
    if (
      addresses.length === 0 ||
      addresses.some(({ address }) => !publicAddress(address))
    ) {
      throw blocked();
    }
  }
  url.hash = "";
  return url;
}

async function readBody(response: ResponseLike) {
  if (Number(response.headers.get("content-length")) > maxBytes) {
    await response.body?.cancel();
    throw new AppError(
      "VALIDATION_ERROR",
      "Source response exceeds the size limit.",
      422,
    );
  }
  const reader = response.body?.getReader();
  if (!reader) return Buffer.alloc(0);
  const chunks: Uint8Array[] = [];
  let length = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return Buffer.concat(chunks, length);
      length += value.length;
      if (length > maxBytes) {
        await reader.cancel();
        throw new AppError(
          "VALIDATION_ERROR",
          "Source response exceeds the size limit.",
          422,
        );
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
}

export function createSafeFetch(
  resolve: Resolve,
  transport: Transport,
  {
    allowHttp = false,
    timeoutMs = 15_000,
  }: { allowHttp?: boolean; timeoutMs?: number } = {},
) {
  return async (raw: string, allowHost?: (hostname: string) => boolean) => {
    const signal = AbortSignal.timeout(timeoutMs);
    let candidate: string | URL = raw;
    const policy = { allowHttp, ...(allowHost && { allowHost }) };
    try {
      for (let hop = 0; ; hop++) {
        const url = await checkedUrl(candidate, resolve, signal, policy);
        const response = await transport(url, signal);
        if (redirectCodes.has(response.status)) {
          const location = response.headers.get("location");
          await response.body?.cancel();
          if (!location || hop === maxRedirects) throw blocked();
          try {
            candidate = new URL(location, url);
          } catch {
            throw blocked();
          }
          continue;
        }
        if (response.status < 200 || response.status >= 300) {
          await response.body?.cancel();
          throw new AppError(
            "PROVIDER_UNAVAILABLE",
            "Source could not be fetched.",
            502,
          );
        }
        return {
          url,
          bytes: await readBody(response),
          contentType: response.headers.get("content-type"),
        };
      }
    } catch (error) {
      if (error instanceof AppError) throw error;
      throw new AppError(
        "PROVIDER_UNAVAILABLE",
        "Source could not be fetched.",
        502,
      );
    }
  };
}

export function createSmokescreenFetch(proxyUrl: string, allowHttp = false) {
  const agent = new ProxyAgent(proxyUrl);
  return {
    fetchSource: createSafeFetch(
      (host) => lookup(host, { all: true, verbatim: true }),
      (url, signal) =>
        fetch(url, {
          signal,
          dispatcher: agent,
          redirect: "manual",
          headers: {
            accept: "text/html,text/plain,application/json,application/xml",
          },
        }),
      { allowHttp },
    ),
    close: () => agent.close(),
  };
}
