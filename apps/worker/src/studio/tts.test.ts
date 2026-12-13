import { expect, it, vi } from "vitest";
import { createVoiceSynthesizer } from "./tts.js";

const config = {
  ELEVENLABS_API_KEY: "fixture",
  ELEVENLABS_VOICE_HOST_A: "first",
  ELEVENLABS_VOICE_HOST_B: "second",
  GOOGLE_GENERATIVE_AI_API_KEY: "fixture",
  GOOGLE_TTS_MODEL: "fixture-tts",
  GOOGLE_TTS_VOICE_HOST_A: "Kore",
  GOOGLE_TTS_VOICE_HOST_B: "Puck",
  OPENAI_API_KEY: "fixture",
  OPENAI_TTS_VOICE_HOST_A: "alloy",
  OPENAI_TTS_VOICE_HOST_B: "onyx",
  FFMPEG_PATH: "ffmpeg",
  FFPROBE_PATH: "ffprobe",
};
const turn = {
  id: "t1",
  speaker: "HostB" as const,
  text: "A synthetic speech fixture.",
  sourceRefs: [],
};

it("uses the second ElevenLabs voice and retries rate limits", async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(
      new Response(null, { status: 429, headers: { "retry-after": "0" } }),
    )
    .mockResolvedValueOnce(new Response(Uint8Array.of(1, 2, 3)));
  const voice = createVoiceSynthesizer(
    { ...config, TTS_PROVIDER: "elevenlabs" },
    request,
  );
  expect(await voice.speak(turn)).toMatchObject({ format: "mp3" });
  expect(request).toHaveBeenCalledTimes(2);
  expect(request.mock.calls[1]?.[0]).toContain("/text-to-speech/second?");
});

it("asks OpenAI for WAV and hands Gemini PCM to the media processor", async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(new Response(Uint8Array.of(1, 2)))
    .mockResolvedValueOnce(
      Response.json({
        candidates: [
          {
            content: {
              parts: [
                {
                  inlineData: {
                    data: "AQI=",
                    mimeType: "audio/L16;codec=pcm;rate=24000",
                  },
                },
              ],
            },
          },
        ],
      }),
    );
  const openai = createVoiceSynthesizer(
    { ...config, TTS_PROVIDER: "openai" },
    request,
  );
  const google = createVoiceSynthesizer(
    { ...config, TTS_PROVIDER: "google" },
    request,
  );
  expect(await openai.speak(turn)).toMatchObject({ format: "wav" });
  expect(JSON.parse(String(request.mock.calls[0]?.[1]?.body))).toMatchObject({
    voice: "onyx",
    response_format: "wav",
  });
  expect(await google.speak(turn)).toMatchObject({
    format: "pcm24",
    bytes: Buffer.from([1, 2]),
  });
  expect(JSON.parse(String(request.mock.calls[1]?.[1]?.body))).toMatchObject({
    generationConfig: {
      speechConfig: {
        voiceConfig: { prebuiltVoiceConfig: { voiceName: "Puck" } },
      },
    },
  });
});
