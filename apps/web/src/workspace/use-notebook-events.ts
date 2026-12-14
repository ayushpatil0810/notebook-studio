"use client";

import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { z } from "zod";
import { notebookUrl } from "./api";
import type { NotebookDetail } from "./types";

const source = z.object({
  sourceId: z.uuid(),
  status: z.enum([
    "pending_upload",
    "queued",
    "scanning",
    "parsing",
    "indexing",
    "ready",
    "failed",
  ]),
});
const artifact = z.object({
  artifactId: z.uuid(),
  status: z.enum([
    "queued",
    "generating",
    "verifying",
    "synthesizing",
    "ready",
    "failed",
  ]),
});

export const notebookKey = (id: string) => ["notebook", id];

export function useNotebookEvents(id: string) {
  const client = useQueryClient();
  const [connected, setConnected] = useState(false);
  useEffect(() => {
    const key = notebookKey(id);
    const stream = new EventSource(`${notebookUrl(id)}/events`);
    const refresh = () => {
      void client.invalidateQueries({ queryKey: key });
    };
    const onOpen = () => {
      setConnected(true);
      refresh();
    };
    const onError = () => setConnected(false);
    function onSource(event: MessageEvent<string>) {
      try {
        const update = source.parse(JSON.parse(event.data));
        const cached = client.getQueryData<NotebookDetail>(key);
        if (cached)
          client.setQueryData(key, {
            ...cached,
            sources: cached.sources.map((row) =>
              row.id === update.sourceId
                ? { ...row, status: update.status }
                : row,
            ),
          });
        if (
          !cached?.sources.some(({ id }) => id === update.sourceId) ||
          ["ready", "failed"].includes(update.status)
        )
          refresh();
      } catch {
        refresh();
      }
    }
    function onArtifact(event: MessageEvent<string>) {
      try {
        const update = artifact.parse(JSON.parse(event.data));
        const cached = client.getQueryData<NotebookDetail>(key);
        if (cached)
          client.setQueryData(key, {
            ...cached,
            artifacts: cached.artifacts.map((row) =>
              row.id === update.artifactId
                ? { ...row, status: update.status }
                : row,
            ),
          });
        if (
          !cached?.artifacts.some(({ id }) => id === update.artifactId) ||
          ["ready", "failed"].includes(update.status)
        )
          refresh();
      } catch {
        refresh();
      }
    }
    stream.addEventListener("open", onOpen);
    stream.addEventListener("error", onError);
    stream.addEventListener("source.updated", onSource);
    stream.addEventListener("artifact.updated", onArtifact);
    return () => stream.close();
  }, [client, id]);
  return connected;
}
