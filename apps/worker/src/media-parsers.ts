import { Readability } from "@mozilla/readability";
import type { Env } from "@repo/shared/env";
import { AppError } from "@repo/shared/errors";
import { stripHiddenHtml } from "@repo/security/sanitizer";
import type { createSmokescreenFetch } from "@repo/security/ssrf";
import { JSDOM } from "jsdom";
import { parseBuffer } from "music-metadata";
import TurndownService from "turndown";
import { z } from "zod";
import { assembleDocument, markdownPassages } from "./document.js";

export type FetchSource = ReturnType<
  typeof createSmokescreenFetch
>["fetchSource"];
const ytHosts = new Set([
  "www.youtube.com",
  "youtube.com",
  "m.youtube.com",
  "youtu.be",
  "www.youtube-nocookie.com",
]);
const maxAudioSeconds = 180 * 60;
const seconds = z.number().finite().nonnegative();
const deepgramOutput = z.object({
  metadata: z.object({ duration: seconds }),
  results: z.object({
    utterances: z.array(
      z
        .object({
          start: seconds,
          end: seconds,
          transcript: z.string().min(1),
          speaker: z.number().int().nonnegative().optional(),
        })
        .refine(({ start, end }) => end >= start),
    ),
  }),
});
const playerResponse = z.object({
  captions: z
    .object({
      playerCaptionsTracklistRenderer: z.object({
        captionTracks: z.array(
          z.object({
            baseUrl: z.string(),
            languageCode: z.string().optional(),
          }),
        ),
      }),
    })
    .optional(),
  streamingData: z
    .object({
      adaptiveFormats: z
        .array(
          z.object({
            url: z.string().optional(),
            mimeType: z.string().optional(),
            contentLength: z.string().optional(),
          }),
        )
        .optional(),
    })
    .optional(),
  videoDetails: z.object({ title: z.string().optional() }).optional(),
});
const captions = z.object({
  events: z.array(
    z.object({
      tStartMs: seconds,
      dDurationMs: seconds.optional(),
      segs: z.array(z.object({ utf8: z.string() })).optional(),
    }),
  ),
});

function unavailable(message: string) {
  return new AppError("PROVIDER_UNAVAILABLE", message, 503);
}

function invalid(message: string) {
  return new AppError("VALIDATION_ERROR", message, 422);
}

function validAudioDuration(duration: number | undefined) {
  if (!duration || duration > maxAudioSeconds)
    throw invalid("Audio is empty or exceeds the duration limit.");
  return duration;
}

export function createAudioParser(
  env: Pick<Env, "DEEPGRAM_API_KEY">,
  request: typeof fetch = fetch,
) {
  return async (bytes: Buffer, mimeType: string, title: string) => {
    if (!env.DEEPGRAM_API_KEY)
      throw unavailable("Audio transcription is not configured.");
    const metadata = await parseBuffer(
      bytes,
      { mimeType, size: bytes.length },
      { duration: true },
    ).catch(() => {
      throw invalid("Audio could not be parsed.");
    });
    validAudioDuration(metadata.format.duration);
    let parsed: z.infer<typeof deepgramOutput>;
    try {
      const endpoint = new URL("https://api.deepgram.com/v1/listen");
      endpoint.search = new URLSearchParams({
        model: "nova-3",
        smart_format: "true",
        diarize: "true",
        utterances: "true",
      }).toString();
      const response = await request(endpoint, {
        method: "POST",
        headers: {
          authorization: `Token ${env.DEEPGRAM_API_KEY}`,
          "content-type": mimeType,
        },
        body: Uint8Array.from(bytes),
        signal: AbortSignal.timeout(300_000),
        redirect: "error",
      });
      if (!response.ok) throw unavailable("Audio transcription failed.");
      parsed = deepgramOutput.parse(await response.json());
    } catch {
      throw unavailable("Audio transcription failed.");
    }
    const durationSeconds = validAudioDuration(parsed.metadata.duration);
    return assembleDocument(
      title,
      parsed.results.utterances.map(({ start, end, transcript, speaker }) => ({
        text:
          speaker === undefined
            ? transcript
            : `Speaker ${speaker + 1}: ${transcript}`,
        timestampStart: start,
        timestampEnd: end,
      })),
      null,
      durationSeconds,
    );
  };
}

export function createWebParser(fetchSource: FetchSource) {
  return async (url: string, title: string) => {
    const response = await fetchSource(url);
    if (response.contentType && /^text\/plain\b/iu.test(response.contentType)) {
      return assembleDocument(
        title,
        markdownPassages(response.bytes.toString("utf8")),
      );
    }
    if (response.contentType && !/^text\/html\b/iu.test(response.contentType)) {
      throw invalid("Web source does not contain supported text.");
    }
    const dom = new JSDOM(stripHiddenHtml(response.bytes.toString("utf8")), {
      url: response.url.href,
    });
    try {
      const article = new Readability(dom.window.document).parse();
      if (!article?.content)
        throw invalid("Web source does not contain readable article text.");
      const markdown = new TurndownService({ headingStyle: "atx" }).turndown(
        article.content,
      );
      return assembleDocument(
        article.title || title,
        markdownPassages(markdown),
      );
    } finally {
      dom.window.close();
    }
  };
}

function canonicalVideo(raw: string) {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw invalid("Invalid YouTube video URL.");
  }
  const path = url.pathname.split("/").filter(Boolean);
  const id =
    url.hostname === "youtu.be"
      ? path[0]
      : (url.searchParams.get("v") ??
        (path[0] === "shorts" || path[0] === "embed" || path[0] === "live"
          ? path[1]
          : null));
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.port ||
    !ytHosts.has(url.hostname) ||
    !id ||
    !/^[\w-]{11}$/u.test(id)
  ) {
    throw invalid("Invalid YouTube video URL.");
  }
  return `https://www.youtube.com/watch?v=${id}`;
}

function extractPlayer(html: string) {
  const assignment =
    /(?:\bytInitialPlayerResponse\b|"ytInitialPlayerResponse")\s*[:=]\s*(?=\{)/u.exec(
      html,
    );
  if (!assignment)
    throw invalid(
      "The YouTube video has no accessible public player response.",
    );
  const start = assignment.index + assignment[0].length;
  let depth = 0;
  let quoted = false;
  let escaped = false;
  for (let index = start; index < html.length; index++) {
    const symbol = html[index];
    if (quoted) {
      if (escaped) escaped = false;
      else if (symbol === "\\") escaped = true;
      else if (symbol === '"') quoted = false;
    } else if (symbol === '"') {
      quoted = true;
    } else if (symbol === "{") {
      depth++;
    } else if (symbol === "}" && --depth === 0) {
      try {
        return playerResponse.parse(JSON.parse(html.slice(start, index + 1)));
      } catch {
        throw invalid("The YouTube player returned an unsupported response.");
      }
    }
  }
  throw invalid("The YouTube player returned an incomplete response.");
}

const googleVideoHost = (host: string) => host.endsWith(".googlevideo.com");
const knownAudioTypes = new Set(["audio/mp4", "audio/webm"]);

export function createYouTubeParser(
  fetchSource: FetchSource,
  audio: ReturnType<typeof createAudioParser>,
) {
  return async (raw: string, title: string) => {
    const page = await fetchSource(canonicalVideo(raw), (host) =>
      ytHosts.has(host),
    );
    const player = extractPlayer(page.bytes.toString("utf8"));
    const name = player.videoDetails?.title || title;
    const tracks =
      player.captions?.playerCaptionsTracklistRenderer.captionTracks;
    const track =
      tracks?.find(({ languageCode }) => languageCode === "en") ?? tracks?.[0];
    if (track) {
      const url = URL.parse(track.baseUrl);
      if (!url || url.pathname !== "/api/timedtext")
        throw invalid("Invalid YouTube caption track.");
      url.searchParams.set("fmt", "json3");
      const result = await fetchSource(url.href, (host) => ytHosts.has(host));
      let parsed: z.infer<typeof captions> | undefined;
      try {
        parsed = captions.parse(JSON.parse(result.bytes.toString("utf8")));
      } catch (error) {
        if (!(error instanceof SyntaxError || error instanceof z.ZodError))
          throw error;
      }
      const passages =
        parsed?.events.flatMap((event) => {
          const text = event.segs
            ?.map(({ utf8 }) => utf8)
            .join("")
            .trim();
          return text
            ? [
                {
                  text,
                  timestampStart: event.tStartMs / 1000,
                  timestampEnd:
                    (event.tStartMs + (event.dDurationMs ?? 0)) / 1000,
                },
              ]
            : [];
        }) ?? [];
      if (passages.length)
        return assembleDocument(
          name,
          passages,
          null,
          passages.at(-1)?.timestampEnd ?? null,
        );
    }
    for (const format of player.streamingData?.adaptiveFormats ?? []) {
      const mime = format.mimeType?.split(";", 1)[0];
      const url = format.url && URL.parse(format.url);
      const length = Number(format.contentLength);
      if (
        mime &&
        knownAudioTypes.has(mime) &&
        url &&
        googleVideoHost(url.hostname) &&
        url.pathname === "/videoplayback" &&
        length > 0 &&
        length <= 15 * 1024 ** 2
      ) {
        const result = await fetchSource(url.href, googleVideoHost);
        return await audio(result.bytes, mime, name);
      }
    }
    throw invalid("The YouTube video has no usable public captions or audio.");
  };
}
