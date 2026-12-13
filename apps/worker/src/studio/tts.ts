import { setTimeout as delay } from "node:timers/promises";
import type { AudioTurn } from "@repo/shared/artifact-schemas";
import type { Env } from "@repo/shared/env";
import { AppError } from "@repo/shared/errors";
import { z } from "zod";
import { stitchAudio, type SpeechAudio } from "./ffmpeg.js";

const maxResponseBytes = 16 * 1024 * 1024;
const googleAudio = z.object({
  candidates: z
    .array(
      z.object({
        content: z.object({
          parts: z.array(
            z.object({
              inlineData: z
                .object({
                  data: z.string().min(1).max(maxResponseBytes),
                  mimeType: z.string(),
                })
                .optional(),
            }),
          ),
        }),
      }),
    )
    .min(1),
});

type SpeechEnv = Pick<
  Env,
  | "TTS_PROVIDER"
  | "ELEVENLABS_API_KEY"
  | "ELEVENLABS_VOICE_HOST_A"
  | "ELEVENLABS_VOICE_HOST_B"
  | "GOOGLE_GENERATIVE_AI_API_KEY"
  | "GOOGLE_TTS_VOICE_HOST_A"
  | "GOOGLE_TTS_VOICE_HOST_B"
  | "GOOGLE_TTS_MODEL"
  | "OPENAI_API_KEY"
  | "OPENAI_TTS_VOICE_HOST_A"
  | "OPENAI_TTS_VOICE_HOST_B"
  | "FFMPEG_PATH"
  | "FFPROBE_PATH"
>;

function unavailable() {
  return new AppError(
    "PROVIDER_UNAVAILABLE",
    "Voice synthesis is unavailable.",
    503,
  );
}

async function boundedBytes(response: Response) {
  const reader = response.body?.getReader();
  if (!reader) throw unavailable();
  let length = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.length;
      if (length > maxResponseBytes) {
        await reader.cancel();
        throw unavailable();
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  if (!length) throw unavailable();
  return Buffer.concat(chunks, length);
}

export function createVoiceSynthesizer(
  env: SpeechEnv,
  request: typeof fetch = fetch,
) {
  const provider = env.TTS_PROVIDER;
  const settings = {
    elevenlabs: {
      key: env.ELEVENLABS_API_KEY,
      model: "eleven_multilingual_v2",
      voices: [
        env.ELEVENLABS_VOICE_HOST_A ?? "21m00Tcm4TlvDq8ikWAM",
        env.ELEVENLABS_VOICE_HOST_B ?? "AZnzlk1XvdvUeBnXmlld",
      ],
    },
    google: {
      key: env.GOOGLE_GENERATIVE_AI_API_KEY,
      model: env.GOOGLE_TTS_MODEL,
      voices: [env.GOOGLE_TTS_VOICE_HOST_A, env.GOOGLE_TTS_VOICE_HOST_B],
    },
    openai: {
      key: env.OPENAI_API_KEY,
      model: "gpt-4o-mini-tts",
      voices: [env.OPENAI_TTS_VOICE_HOST_A, env.OPENAI_TTS_VOICE_HOST_B],
    },
  }[provider];
  const model = settings.model;

  async function post(
    url: string,
    headers: Record<string, string>,
    body: unknown,
  ) {
    for (let attempt = 0; attempt < 3; attempt++) {
      let retryMs = 250 * 2 ** attempt;
      let response: Response | undefined;
      try {
        response = await request(url, {
          method: "POST",
          headers: { "content-type": "application/json", ...headers },
          body: JSON.stringify(body),
          redirect: "error",
          signal: AbortSignal.timeout(45_000),
        });
      } catch (error) {
        if (!(error instanceof Error)) throw unavailable();
      }
      if (response?.ok) {
        try {
          return await boundedBytes(response);
        } catch {
          throw unavailable();
        }
      }
      if (response) {
        await response.body?.cancel();
        if (response.status !== 429 && response.status < 500)
          throw unavailable();
        const retryAfter = response.headers.get("retry-after");
        const seconds = retryAfter === null ? NaN : Number(retryAfter);
        if (Number.isFinite(seconds))
          retryMs = Math.max(0, Math.min(10_000, seconds * 1_000));
      }
      if (attempt < 2) await delay(retryMs);
    }
    throw unavailable();
  }

  async function speak(turn: AudioTurn): Promise<SpeechAudio> {
    const voice = settings.voices[turn.speaker === "HostA" ? 0 : 1];
    const key = settings.key;
    if (!voice || settings.voices[0] === settings.voices[1] || !key)
      throw unavailable();
    if (provider === "elevenlabs") {
      const bytes = await post(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(voice)}?output_format=mp3_44100_128`,
        { "xi-api-key": key },
        { model_id: model, text: turn.text },
      );
      return { bytes, format: "mp3" };
    }
    if (provider === "openai") {
      const bytes = await post(
        "https://api.openai.com/v1/audio/speech",
        { authorization: `Bearer ${key}` },
        { model, voice, input: turn.text, response_format: "wav" },
      );
      return { bytes, format: "wav" };
    }
    const response = await post(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
      { "x-goog-api-key": key },
      {
        contents: [{ role: "user", parts: [{ text: turn.text }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: voice } },
          },
        },
      },
    );
    try {
      const { candidates } = googleAudio.parse(
        JSON.parse(response.toString("utf8")),
      );
      const inline = candidates[0]?.content.parts.find(
        (part) => part.inlineData,
      )?.inlineData;
      if (!inline) throw unavailable();
      const bytes = Buffer.from(inline.data, "base64");
      if (inline.mimeType === "audio/wav") return { bytes, format: "wav" };
      if (
        /^audio\/l16(?:;\s*codec=pcm)?;\s*rate=24000$/iu.test(
          inline.mimeType,
        ) &&
        bytes.length % 2 === 0
      )
        return { bytes, format: "pcm24" };
      throw unavailable();
    } catch {
      throw unavailable();
    }
  }

  return { provider, model, speak };
}

async function synthesizeInOrder(
  speak: ReturnType<typeof createVoiceSynthesizer>["speak"],
  turns: readonly AudioTurn[],
) {
  const audio: SpeechAudio[] = [];
  let totalBytes = 0;
  for (let index = 0; index < turns.length; index += 4) {
    const group = turns.slice(index, index + 4);
    const responses = await Promise.allSettled(group.map(speak));
    for (const result of responses) {
      if (result.status === "rejected") throw unavailable();
      totalBytes += result.value.bytes.length;
      if (totalBytes > 64 * 1024 * 1024) throw unavailable();
      audio.push(result.value);
    }
  }
  return audio;
}

export function createAudioMaster(env: SpeechEnv) {
  const synth = createVoiceSynthesizer(env);
  return async (turns: readonly AudioTurn[]) => {
    const parts = await synthesizeInOrder(synth.speak, turns);
    const mastered = await stitchAudio(parts, {
      ffmpeg: env.FFMPEG_PATH,
      ffprobe: env.FFPROBE_PATH,
    });
    return { ...mastered, provider: synth.provider, model: synth.model };
  };
}
