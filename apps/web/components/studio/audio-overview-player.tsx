"use client";

import type { artifactPayloadSchemas } from "@repo/shared/artifact-schemas";
import { useQuery } from "@tanstack/react-query";
import { Download, Pause, Play } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import type WaveSurfer from "wavesurfer.js";
import { api, messageFor, notebookUrl } from "@web/workspace/api";
import { timestamp } from "../chat/citation-badge";
import { SafeMarkdown } from "../chat/safe-markdown";

type Overview = ReturnType<typeof artifactPayloadSchemas.audio_overview.parse>;

export function AudioOverviewPlayer({
  id,
  artifactId,
  overview,
  referenceButtons,
}: {
  id: string;
  artifactId: string;
  overview: Overview;
  referenceButtons(refs: string[]): ReactNode;
}) {
  const signed = useQuery({
    queryKey: ["overview-audio", id, artifactId],
    queryFn: () =>
      api<{ url: string; downloadUrl: string }>(
        `${notebookUrl(id)}/artifacts/${artifactId}/audio-url`,
      ),
    staleTime: 720_000,
  });
  const [time, setTime] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [waveFailed, setWaveFailed] = useState(false);
  const [speed, setSpeed] = useState(1);
  const wave = useRef<WaveSurfer | undefined>(undefined);
  const waveform = useRef<HTMLDivElement>(null);
  const media = useRef<HTMLAudioElement>(null);
  const highlight = useRef<HTMLElement>(null);
  const transcript = useRef<HTMLDivElement>(null);
  const active = overview.script.find(
    ({ startSec, endSec }) =>
      startSec !== undefined &&
      endSec !== undefined &&
      time >= startSec &&
      time < endSec,
  );
  const url = signed.data?.url;

  useEffect(() => {
    if (!url) return;
    let disposed = false;
    let instance: WaveSurfer | undefined;
    void import("wavesurfer.js")
      .then(({ default: Wave }) => {
        if (disposed || !waveform.current || !media.current) return;
        instance = Wave.create({
          container: waveform.current,
          media: media.current,
          url,
          height: 55,
          waveColor: "#8cb5a1",
          progressColor: "#1c654f",
          cursorColor: "#194c3d",
          barWidth: 2,
          barGap: 2,
          barRadius: 2,
        });
        wave.current = instance;
        instance.on("error", () => {
          if (!disposed) setWaveFailed(true);
        });
      })
      .catch(() => {
        if (!disposed) setWaveFailed(true);
      });
    return () => {
      disposed = true;
      instance?.destroy();
      wave.current = undefined;
    };
  }, [url]);
  useEffect(() => {
    const row = highlight.current;
    const parent = transcript.current;
    if (!row || !parent) return;
    const shift =
      row.getBoundingClientRect().top - parent.getBoundingClientRect().top - 12;
    if (shift < 0 || shift + row.clientHeight > parent.clientHeight)
      parent.scrollBy({ top: shift, behavior: "smooth" });
  }, [active?.id]);

  function seek(seconds: number) {
    if (media.current) media.current.currentTime = seconds;
    setTime(seconds);
  }
  async function toggle() {
    try {
      if (wave.current && !waveFailed) await wave.current.playPause();
      else if (media.current?.paused) await media.current.play();
      else media.current?.pause();
    } catch {
      setWaveFailed(true);
    }
  }
  return (
    <div className="stack overview-player">
      {signed.error && (
        <div className="stack">
          <p role="alert" className="inline-error">
            {messageFor(signed.error)}
          </p>
          <button className="button" onClick={() => void signed.refetch()}>
            Retry audio
          </button>
        </div>
      )}
      {signed.isPending && (
        <p role="status" className="muted">
          Loading audio…
        </p>
      )}
      {url && (
        <div className="overview-player-controls">
          <audio
            ref={media}
            src={url}
            preload="metadata"
            controls={waveFailed}
            onTimeUpdate={(event) => setTime(event.currentTarget.currentTime)}
            onPlay={() => setPlaying(true)}
            onPause={() => setPlaying(false)}
            onEnded={() => setPlaying(false)}
          />
          <div ref={waveform} aria-label="Audio waveform" />
          <div className="play-controls">
            <button
              className="button primary icon-button"
              aria-label={playing ? "Pause overview" : "Play overview"}
              onClick={() => void toggle()}
            >
              {playing ? <Pause size={17} /> : <Play size={17} />}
            </button>
            <span>
              {timestamp(time)} / {timestamp(overview.durationSeconds)}
            </span>
            <input
              type="range"
              aria-label="Audio position"
              min={0}
              max={overview.durationSeconds}
              step={0.1}
              value={Math.min(time, overview.durationSeconds)}
              onChange={(event) => seek(Number(event.target.value))}
            />
            <select
              aria-label="Playback speed"
              value={speed}
              onChange={(event) => {
                const rate = Number(event.target.value);
                setSpeed(rate);
                if (media.current) media.current.playbackRate = rate;
              }}
            >
              <option value={1}>1×</option>
              <option value={1.25}>1.25×</option>
              <option value={1.5}>1.5×</option>
              <option value={2}>2×</option>
            </select>
            <a
              href={signed.data?.downloadUrl ?? url}
              download="audio-overview.mp3"
              className="button quiet icon-button"
              aria-label="Download audio overview"
            >
              <Download size={17} />
            </a>
          </div>
        </div>
      )}
      <h3>Transcript</h3>
      <div ref={transcript} className="overview-transcript">
        {overview.script.map((turn) => (
          <article
            key={turn.id}
            ref={active?.id === turn.id ? highlight : undefined}
            data-active={active?.id === turn.id}
          >
            <button
              className="button quiet"
              type="button"
              disabled={turn.startSec === undefined}
              onClick={() => {
                if (turn.startSec !== undefined) seek(turn.startSec);
              }}
              aria-label={`Seek to ${turn.speaker === "HostA" ? "Alex" : "Sam"} at ${timestamp(turn.startSec ?? 0)}`}
            >
              {turn.speaker === "HostA" ? "Alex" : "Sam"}{" "}
              <span>
                {turn.startSec === undefined ? "" : timestamp(turn.startSec)}
              </span>
            </button>
            <SafeMarkdown markdown={turn.text} />
            {referenceButtons(turn.sourceRefs)}
          </article>
        ))}
      </div>
    </div>
  );
}
