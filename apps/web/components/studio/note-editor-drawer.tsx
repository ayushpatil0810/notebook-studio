"use client";

import { useQueryClient } from "@tanstack/react-query";
import { BookOpen } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, messageFor, notebookUrl } from "@web/workspace/api";
import { WorkspaceDialog } from "@web/workspace/dialog";
import type { WorkspaceArtifact } from "@web/workspace/types";
import { notebookKey } from "@web/workspace/use-notebook-events";

export function NoteEditorDrawer({
  id,
  artifact,
  initialMarkdown,
  onClose,
}: {
  id: string;
  artifact: WorkspaceArtifact;
  initialMarkdown: string;
  onClose(): void;
}) {
  const [title, setTitle] = useState(artifact.title);
  const [markdown, setMarkdown] = useState(initialMarkdown);
  const [status, setStatus] = useState("All changes saved");
  const [error, setError] = useState("");
  const [promoting, setPromoting] = useState(false);
  const [promoted, setPromoted] = useState(false);
  const latest = useRef({ title: artifact.title, markdown: initialMarkdown });
  const saved = useRef(latest.current);
  const pending = useRef(Promise.resolve());
  const client = useQueryClient();
  const base = `${notebookUrl(id)}/artifacts/${artifact.id}`;
  const persist = useCallback(() => {
    const value = latest.current;
    const work = pending.current
      .catch(() => undefined)
      .then(async () => {
        if (value === saved.current) return;
        if (!value.title.trim()) {
          setError("Give the note a title before saving.");
          throw new Error("A note title is required.");
        }
        setStatus("Saving…");
        try {
          await api(base, {
            method: "PATCH",
            body: JSON.stringify({
              title: value.title.trim(),
              payload: { markdown: value.markdown },
            }),
          });
          saved.current = value;
          setStatus(
            latest.current === value ? "All changes saved" : "Unsaved changes",
          );
          setError("");
          void client.invalidateQueries({ queryKey: notebookKey(id) });
        } catch (requestError) {
          setStatus("Unsaved changes");
          setError(messageFor(requestError));
          throw requestError;
        }
      });
    pending.current = work;
    return work;
  }, [base, client, id]);
  useEffect(() => {
    if (latest.current === saved.current) return;
    const timer = setTimeout(() => void persist().catch(() => undefined), 550);
    return () => clearTimeout(timer);
  }, [markdown, persist, title]);

  function update(value: { title: string; markdown: string }) {
    latest.current = value;
    setStatus("Unsaved changes");
    setError("");
  }
  async function promote() {
    setPromoting(true);
    try {
      await persist();
      await api(`${base}/promote`, { method: "POST", body: "{}" });
      setPromoted(true);
      void client.invalidateQueries({ queryKey: notebookKey(id) });
    } catch (requestError) {
      setError(messageFor(requestError));
    } finally {
      setPromoting(false);
    }
  }
  return (
    <WorkspaceDialog
      title="Edit note"
      onClose={() => {
        if (!promoting)
          void persist()
            .then(onClose)
            .catch(() => undefined);
      }}
    >
      <div className="stack note-editor">
        <label>
          Note title
          <input
            maxLength={120}
            value={title}
            disabled={promoting}
            onChange={(event) => {
              const value = event.target.value;
              setTitle(value);
              update({ title: value, markdown });
            }}
          />
        </label>
        <label>
          Note Markdown
          <textarea
            rows={10}
            maxLength={500_000}
            value={markdown}
            disabled={promoting}
            onChange={(event) => {
              const value = event.target.value;
              setMarkdown(value);
              update({ title, markdown: value });
            }}
          />
        </label>
        {error && (
          <p role="alert" className="inline-error">
            {error}
          </p>
        )}
        <footer className="dialog-actions note-footer">
          <small role="status">{promoted ? "Added to Sources." : status}</small>
          <button
            className="button primary"
            type="button"
            disabled={
              promoting || promoted || !markdown.trim() || !title.trim()
            }
            onClick={() => void promote()}
          >
            <BookOpen size={16} />
            {promoting ? "Converting…" : "Convert to Source"}
          </button>
        </footer>
      </div>
    </WorkspaceDialog>
  );
}
