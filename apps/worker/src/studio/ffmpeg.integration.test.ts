import { execFile, spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";
import { parseLoudnessReport, stitchAudio } from "./ffmpeg.js";

const run = promisify(execFile);
const ffmpeg = process.env.FFMPEG_PATH ?? "ffmpeg";
const ffprobe = process.env.FFPROBE_PATH ?? "ffprobe";
const canRun =
  process.env.FFMPEG_INTEGRATION === "1" ||
  [ffmpeg, ffprobe].every(
    (binary) =>
      spawnSync(binary, ["-version"], { windowsHide: true }).status === 0,
  );

it("reads the loudness report before the output summary", () => {
  const stderr = [
    "[Parsed_loudnorm_0 @ 0x1234]",
    JSON.stringify(
      {
        input_i: "-22.30",
        input_tp: "-7.20",
        input_lra: "1.00",
        input_thresh: "-32.10",
        target_offset: "0.05",
      },
      null,
      2,
    ),
    "[out#0/null @ 0x4567] video:0KiB audio:1632KiB",
  ].join("\n");
  expect(parseLoudnessReport(stderr)).toEqual({
    input_i: -22.3,
    input_tp: -7.2,
    input_lra: 1,
    input_thresh: -32.1,
    target_offset: 0.05,
  });
});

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
      const stats = parseLoudnessReport(stderr);
      expect(stats.input_i).toBeGreaterThan(-17);
      expect(stats.input_i).toBeLessThan(-15);
      expect(stats.input_tp).toBeLessThanOrEqual(-1.3);
    } finally {
      await rm(directory, { recursive: true, force: true, maxRetries: 3 });
    }
  },
  45_000,
);
