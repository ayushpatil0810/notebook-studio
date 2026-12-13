import { execFile, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { z } from "zod";
import { stitchAudio } from "./ffmpeg.js";

const run = promisify(execFile);
const ffmpeg = process.env.FFMPEG_PATH ?? "ffmpeg";
const ffprobe = process.env.FFPROBE_PATH ?? "ffprobe";
const canRun =
  process.env.FFMPEG_INTEGRATION === "1" ||
  [ffmpeg, ffprobe].every(
    (binary) =>
      spawnSync(binary, ["-version"], { windowsHide: true }).status === 0,
  );

it.runIf(canRun)(
  "stitches synthetic voices, preserves the gap, and masters loudness to -16 LUFS",
  async () => {
    const directory = await mkdtemp(join(tmpdir(), "notebook-audio-test-"));
    try {
      for (const [index, frequency] of [440, 660].entries()) {
        await run(
          ffmpeg,
          [
            "-hide_banner",
            "-loglevel",
            "error",
            "-f",
            "lavfi",
            "-i",
            `sine=frequency=${frequency}:sample_rate=24000:duration=2`,
            "-af",
            index === 0 ? "volume=0.4" : "volume=1.4",
            `voice-${index}.wav`,
          ],
          { cwd: directory, windowsHide: true },
        );
      }
      const voices = await Promise.all(
        [0, 1].map(async (index) => ({
          bytes: await readFile(join(directory, `voice-${index}.wav`)),
          format: "wav" as const,
        })),
      );
      const mastered = await stitchAudio(voices, { ffmpeg, ffprobe });
      expect(mastered.durationSeconds).toBeGreaterThanOrEqual(4.35);
      expect(mastered.durationSeconds).toBeLessThan(4.45);
      expect(mastered.timings).toEqual([
        { startSec: 0, endSec: 2 },
        { startSec: 2.35, endSec: 4.35 },
      ]);
      await writeFile(join(directory, "master.mp3"), mastered.bytes);
      const { stdout } = await run(
        ffprobe,
        [
          "-v",
          "error",
          "-show_entries",
          "stream=codec_name,sample_rate,channels,bit_rate",
          "-of",
          "json",
          "master.mp3",
        ],
        { cwd: directory, windowsHide: true },
      );
      expect(JSON.parse(stdout)).toMatchObject({
        streams: [
          {
            codec_name: "mp3",
            sample_rate: "44100",
            channels: 1,
            bit_rate: "128000",
          },
        ],
      });
      const { stderr } = await run(
        ffmpeg,
        [
          "-hide_banner",
          "-i",
          "master.mp3",
          "-af",
          "loudnorm=I=-16:TP=-1.5:LRA=11:print_format=json",
          "-f",
          "null",
          "-",
        ],
        { cwd: directory, windowsHide: true },
      );
      const output: unknown = JSON.parse(
        /\{[^{}]+\}\s*$/u.exec(stderr)?.[0] ?? "{}",
      );
      const stats = z
        .object({
          input_i: z.coerce.number().finite(),
          input_tp: z.coerce.number().finite(),
        })
        .parse(output);
      expect(stats.input_i).toBeGreaterThan(-17);
      expect(stats.input_i).toBeLessThan(-15);
      expect(stats.input_tp).toBeLessThanOrEqual(-1.3);
    } finally {
      await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    }
  },
  45_000,
);
