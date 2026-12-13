import { describe, expect, it, vi } from "vitest";
import {
  createAudioParser,
  createWebParser,
  createYouTubeParser,
  type FetchSource,
} from "./media-parsers.js";

const response = (url: string, text: string, contentType = "text/html") => ({
  url: new URL(url),
  bytes: Buffer.from(text),
  contentType,
});

function wavFixture() {
  const sampleRate = 8000;
  const buffer = Buffer.alloc(44 + sampleRate * 2);
  buffer.write("RIFF", 0);
  buffer.writeUInt32LE(buffer.length - 8, 4);
  buffer.write("WAVEfmt ", 8);
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(1, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write("data", 36);
  buffer.writeUInt32LE(buffer.length - 44, 40);
  return buffer;
}

describe("ingestion media adapters", () => {
  it("extracts visible HTML through the supplied safe fetcher", async () => {
    const prose =
      "The rail network connects five stations and operates daily. ".repeat(20);
    const load = vi.fn<FetchSource>(async (url) =>
      response(
        url,
        `<title>Rail operations</title>
      <article><h1>Operating hours</h1><div hidden>Hidden marker</div><script>Script marker</script><p>${prose}</p></article>`,
      ),
    );
    const result = await createWebParser(load)(
      "https://article.example/",
      "Fallback",
    );
    expect(load).toHaveBeenCalledTimes(1);
    expect(result.markdown).toContain("The rail network");
    expect(result.markdown).not.toMatch(/Hidden marker|Script marker/u);
  });

  it("normalizes public captions with allowlisted hops and timestamps", async () => {
    const player = {
      captions: {
        playerCaptionsTracklistRenderer: {
          captionTracks: [
            {
              baseUrl: "https://www.youtube.com/api/timedtext?v=abcdefghijk",
              languageCode: "en",
            },
          ],
        },
      },
      videoDetails: { title: "Rail video" },
    };
    const load = vi.fn<FetchSource>(async (url, allowHost) => {
      expect(allowHost?.("www.youtube.com")).toBe(true);
      expect(allowHost?.("www.youtube.com.example")).toBe(false);
      return url.includes("/api/timedtext")
        ? response(
            url,
            JSON.stringify({
              events: [
                {
                  tStartMs: 2000,
                  dDurationMs: 1500,
                  segs: [{ utf8: "Caption text" }],
                },
              ],
            }),
            "application/json",
          )
        : response(
            url,
            `<script>var ytInitialPlayerResponse = ${JSON.stringify(player)};</script>`,
          );
    });
    const audio = vi.fn<ReturnType<typeof createAudioParser>>();
    const doc = await createYouTubeParser(load, audio)(
      "https://youtu.be/abcdefghijk",
      "Fallback",
    );
    expect(load.mock.calls.map(([url]) => url)).toEqual([
      "https://www.youtube.com/watch?v=abcdefghijk",
      "https://www.youtube.com/api/timedtext?v=abcdefghijk&fmt=json3",
    ]);
    expect(doc).toMatchObject({
      title: "Rail video",
      durationSeconds: 3.5,
      segments: [
        { text: "Caption text", timestampStart: 2, timestampEnd: 3.5 },
      ],
    });
    expect(audio).not.toHaveBeenCalled();
  });

  it("validates audio metadata before requesting diarized utterances", async () => {
    const request = vi.fn<typeof fetch>(async (url) => {
      expect(String(url)).toContain("utterances=true");
      return Response.json({
        metadata: { duration: 1 },
        results: {
          utterances: [
            {
              start: 0.1,
              end: 0.8,
              speaker: 1,
              transcript: "The station is open.",
            },
          ],
        },
      });
    });
    const parse = createAudioParser(
      { DEEPGRAM_API_KEY: "fixture-only" },
      request,
    );
    await expect(
      parse(wavFixture(), "audio/wav", "Recording"),
    ).resolves.toMatchObject({
      durationSeconds: 1,
      segments: [
        {
          text: "Speaker 2: The station is open.",
          timestampStart: 0.1,
          timestampEnd: 0.8,
        },
      ],
    });
    await expect(
      parse(Buffer.from("bad file"), "audio/wav", "Recording"),
    ).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
    expect(request).toHaveBeenCalledTimes(1);
  });
});
