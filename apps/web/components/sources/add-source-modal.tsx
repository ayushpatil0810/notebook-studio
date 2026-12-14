"use client";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { FileUp, Globe, TextCursorInput } from "lucide-react";
import { useRef, useState, type FormEvent } from "react";
import {
  api,
  messageFor,
  notebookUrl,
  WorkspaceRequestError,
} from "@web/workspace/api";
import { WorkspaceDialog } from "@web/workspace/dialog";
import { notebookKey } from "@web/workspace/use-notebook-events";

const modes = [
  { type: "file", label: "Files", Icon: FileUp },
  { type: "link", label: "Link", Icon: Globe },
  { type: "text", label: "Paste text", Icon: TextCursorInput },
] as const;
type Mode = (typeof modes)[number]["type"];
const fileTypes = {
  pdf: "pdf",
  docx: "docx",
  md: "markdown",
  markdown: "markdown",
  mp3: "audio",
  wav: "audio",
  m4a: "audio",
  ogg: "audio",
  flac: "audio",
  aac: "audio",
  opus: "audio",
} as const;

function typeFor(file: File) {
  const extension = file.name.split(".").at(-1)?.toLowerCase() ?? "";
  return Object.hasOwn(fileTypes, extension)
    ? fileTypes[extension as keyof typeof fileTypes]
    : undefined;
}

function putFile(url: string, file: File, report: (percent: number) => void) {
  return new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", url);
    xhr.timeout = 120_000;
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable)
        report(Math.floor((event.loaded / event.total) * 100));
    };
    xhr.onload = () =>
      xhr.status >= 200 && xhr.status < 300
        ? resolve()
        : reject(
            new WorkspaceRequestError(
              xhr.status,
              "The file upload failed. Try again.",
            ),
          );
    xhr.onerror = xhr.ontimeout = () =>
      reject(
        new WorkspaceRequestError(
          0,
          "The file could not be uploaded. Check your connection and try again.",
        ),
      );
    xhr.send(file);
  });
}

export function AddSourceModal({
  id,
  onClose,
}: {
  id: string;
  onClose(): void;
}) {
  const [mode, setMode] = useState<Mode>("file");
  const [file, setFile] = useState<File | null>(null);
  const [progress, setProgress] = useState<number | null>(null);
  const [dragging, setDragging] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const uploaded = useRef<{ file: File; sourceId: string } | null>(null);
  const query = useQueryClient();
  const base = `${notebookUrl(id)}/sources`;
  const add = useMutation({
    mutationFn: async (form: FormData) => {
      if (mode === "file") {
        if (!file)
          throw new WorkspaceRequestError(400, "Choose a file to upload.");
        const type = typeFor(file);
        if (!type)
          throw new WorkspaceRequestError(
            400,
            "Choose a PDF, DOCX, Markdown, or supported audio file.",
          );
        if (!file.size)
          throw new WorkspaceRequestError(400, "Choose a file with content.");
        let sourceId =
          uploaded.current?.file === file
            ? uploaded.current.sourceId
            : undefined;
        if (!sourceId) {
          setProgress(0);
          const target = await api<{ sourceId: string; uploadUrl: string }>(
            `${base}/presign`,
            {
              method: "POST",
              body: JSON.stringify({
                filename: file.name,
                byteSize: file.size,
                type,
              }),
            },
          );
          await putFile(target.uploadUrl, file, setProgress);
          sourceId = target.sourceId;
          uploaded.current = { file, sourceId };
        }
        await api(`${base}/${sourceId}/commit`, { method: "POST", body: "{}" });
      } else if (mode === "link") {
        const url = String(form.get("url") ?? "");
        let host: string;
        try {
          host = new URL(url).hostname.toLowerCase();
        } catch {
          throw new WorkspaceRequestError(400, "Enter a valid HTTPS address.");
        }
        const type = [
          "youtube.com",
          "www.youtube.com",
          "m.youtube.com",
          "youtu.be",
        ].includes(host)
          ? "youtube"
          : "url";
        await api(`${base}/url`, {
          method: "POST",
          body: JSON.stringify({ url, type }),
        });
      } else {
        await api(`${base}/text`, {
          method: "POST",
          body: JSON.stringify({
            title: form.get("title"),
            content: form.get("content"),
          }),
        });
      }
    },
    onSuccess: () => {
      void query.invalidateQueries({ queryKey: notebookKey(id) });
      onClose();
    },
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!add.isPending) add.mutate(new FormData(event.currentTarget));
  }
  return (
    <WorkspaceDialog
      title="Add a source"
      onClose={() => {
        if (!add.isPending) onClose();
      }}
    >
      <div className="dialog-tabs" aria-label="Source type">
        {modes.map(({ type, label, Icon }) => (
          <button
            type="button"
            key={type}
            className="button quiet"
            aria-pressed={mode === type}
            disabled={add.isPending}
            onClick={() => {
              add.reset();
              setMode(type);
            }}
          >
            <Icon size={16} />
            {label}
          </button>
        ))}
      </div>
      <form className="stack" onSubmit={submit}>
        {mode === "file" && (
          <>
            <input
              type="file"
              ref={fileInput}
              aria-label="Choose source file"
              className="visually-hidden"
              tabIndex={-1}
              accept={Object.keys(fileTypes)
                .map((extension) => `.${extension}`)
                .join(",")}
              onChange={(event) => {
                setProgress(null);
                setFile(event.target.files?.[0] ?? null);
                add.reset();
              }}
            />
            <button
              type="button"
              className="drop-zone"
              data-dragging={dragging}
              disabled={add.isPending}
              onClick={() => fileInput.current?.click()}
              onDragOver={(event) => {
                event.preventDefault();
                setDragging(true);
              }}
              onDragLeave={() => setDragging(false)}
              onDrop={(event) => {
                event.preventDefault();
                setDragging(false);
                if (!add.isPending) {
                  setProgress(null);
                  setFile(event.dataTransfer.files[0] ?? null);
                  add.reset();
                }
              }}
            >
              <FileUp size={25} />
              <strong>{file?.name ?? "Choose a file or drop it here"}</strong>
              <span>PDF, DOCX, audio, or Markdown</span>
            </button>
            {progress !== null && (
              <label className="upload-progress">
                {progress === 100
                  ? "Submitting source"
                  : `Uploading ${progress}%`}
                <progress
                  aria-label="Upload progress"
                  max={100}
                  value={progress}
                />
              </label>
            )}
          </>
        )}
        {mode === "link" && (
          <label>
            Web or YouTube URL
            <input
              type="url"
              name="url"
              placeholder="https://…"
              maxLength={2048}
              required
            />
          </label>
        )}
        {mode === "text" && (
          <>
            <label>
              Title
              <input name="title" required maxLength={200} />
            </label>
            <label>
              Markdown or text
              <textarea name="content" rows={7} required maxLength={500_000} />
            </label>
          </>
        )}
        {add.error && (
          <p role="alert" className="inline-error">
            {messageFor(add.error)}
          </p>
        )}
        <footer className="dialog-actions">
          <button
            className="button quiet"
            type="button"
            onClick={onClose}
            disabled={add.isPending}
          >
            Cancel
          </button>
          <button
            className="button primary"
            disabled={add.isPending || (mode === "file" && !file)}
          >
            {add.isPending ? "Adding…" : "Add source"}
          </button>
        </footer>
      </form>
    </WorkspaceDialog>
  );
}
