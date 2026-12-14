import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { AppError } from "@repo/shared/errors";
import { z } from "zod";

export interface SpeechAudio {
  bytes: Uint8Array;
  format: "mp3" | "wav" | "pcm24";
}

export interface AudioTools {
  ffmpeg: string;
  ffprobe: string;
}

const runProcess = promisify(execFile);
const silenceSeconds = 0.35;
const targetLoudness = "loudnorm=I=-16:TP=-1.5:LRA=11";
const loudness = z.object({
  input_i: z.coerce.number().finite(),
  input_tp: z.coerce.number().finite(),
  input_lra: z.coerce.number().finite(),
  input_thresh: z.coerce.number().finite(),
  target_offset: z.coerce.number().finite(),
});

function audioUnavailable() {
  return new AppError("PROVIDER_UNAVAILABLE", "Audio mastering failed.", 503);
}

export function parseLoudnessReport(stderr: string) {
  const report = /\{\s*"input_i"\s*:[^{}]*\}/u.exec(stderr)?.[0];
  if (!report) throw audioUnavailable();
  try {
    return loudness.parse(JSON.parse(report));
  } catch {
    throw audioUnavailable();
  }
}

async function run(binary: string, args: string[], cwd: string) {
  try {
    return await runProcess(binary, args, {
      cwd,
      windowsHide: true,
      timeout: 180_000,
      maxBuffer: 128 * 1024,
    });
  } catch {
    throw audioUnavailable();
  }
}

export async function probeAudioDuration(
  binary: string,
  file: string,
  cwd: string,
) {
  const { stdout } = await run(
    binary,
    [
      "-v",
      "error",
      "-protocol_whitelist",
      "file,pipe",
      "-show_entries",
      "format=duration",
      "-of",
      "default=noprint_wrappers=1:nokey=1",
      file,
    ],
    cwd,
  );
  const duration = Number(stdout.trim());
  if (!Number.isFinite(duration) || duration <= 0) throw audioUnavailable();
  return duration;
}

async function withTempDirectory<T>(fn: (directory: string) => Promise<T>) {
  const directory = await mkdtemp(join(tmpdir(), "notebook-audio-"));
  try {
    return await fn(directory);
  } finally {
    await rm(directory, { recursive: true, force: true, maxRetries: 3 });
  }
}

export function stitchAudio(audio: readonly SpeechAudio[], tools: AudioTools) {
  if (!audio.length || audio.length > 80) throw audioUnavailable();
  return withTempDirectory(async (directory) => {
    const timings: { startSec: number; endSec: number }[] = [];
    const sequence: string[] = [];
    let cursor = 0;
    const ffmpeg = (args: string[]) =>
      run(
        tools.ffmpeg,
        ["-nostdin", "-hide_banner", "-y", "-filter_threads", "1", ...args],
        directory,
      );
    if (audio.length > 1) {
      await ffmpeg([
        "-loglevel",
        "error",
        "-f",
        "lavfi",
        "-i",
        "anullsrc=r=44100:cl=mono",
        "-t",
        String(silenceSeconds),
        "-c:a",
        "pcm_s16le",
        "gap.wav",
      ]);
    }
    for (const [index, segment] of audio.entries()) {
      if (segment.bytes.length === 0 || segment.bytes.length > 12 * 1024 * 1024)
        throw audioUnavailable();
      const input = `voice-${index}.${segment.format}`;
      const clip = `clip-${index}.wav`;
      await writeFile(join(directory, input), segment.bytes);
      const source =
        segment.format === "pcm24"
          ? ["-f", "s16le", "-ar", "24000", "-ac", "1"]
          : ["-f", segment.format];
      await ffmpeg([
        "-loglevel",
        "error",
        "-protocol_whitelist",
        "file,pipe",
        ...source,
        "-i",
        input,
        "-map",
        "0:a:0",
        "-vn",
        "-ac",
        "1",
        "-ar",
        "44100",
        "-c:a",
        "pcm_s16le",
        clip,
      ]);
      const duration = await probeAudioDuration(tools.ffprobe, clip, directory);
      if (duration > 120) throw audioUnavailable();
      if (index > 0) {
        sequence.push("file 'gap.wav'");
        cursor += silenceSeconds;
      }
      const startSec = cursor;
      cursor += duration;
      timings.push({ startSec, endSec: cursor });
      sequence.push(`file '${clip}'`);
    }
    await writeFile(
      join(directory, "sequence.txt"),
      sequence.join("\n") + "\n",
    );
    const input = [
      "-protocol_whitelist",
      "file,pipe",
      "-f",
      "concat",
      "-safe",
      "1",
      "-i",
      "sequence.txt",
    ];
    const measured = await ffmpeg([
      ...input,
      "-af",
      `${targetLoudness}:print_format=json`,
      "-f",
      "null",
      "-",
    ]);
    const { input_i, input_tp, input_lra, input_thresh, target_offset } =
      parseLoudnessReport(measured.stderr);
    const filter = `${targetLoudness}:measured_I=${input_i}:measured_TP=${input_tp}:measured_LRA=${input_lra}:measured_thresh=${input_thresh}:offset=${target_offset}:linear=true`;
    await ffmpeg([
      "-loglevel",
      "error",
      ...input,
      "-af",
      filter,
      "-ar",
      "44100",
      "-ac",
      "1",
      "-c:a",
      "libmp3lame",
      "-b:a",
      "128k",
      "overview.mp3",
    ]);
    const durationSeconds = await probeAudioDuration(
      tools.ffprobe,
      "overview.mp3",
      directory,
    );
    return {
      bytes: await readFile(join(directory, "overview.mp3")),
      durationSeconds,
      timings,
    };
  });
}
