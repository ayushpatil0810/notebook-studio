"use client";

import { useChat } from "@ai-sdk/react";
import type { CitationRecord } from "@repo/shared/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DefaultChatTransport, type UIMessage } from "ai";
import {
  ArrowUp,
  BookOpen,
  Copy,
  MessageSquare,
  NotebookPen,
  Square,
} from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { useStore } from "zustand";
import { api, messageFor, notebookUrl } from "@web/workspace/api";
import type { WorkspaceStore } from "@web/workspace/state";
import type { NotebookDetail } from "@web/workspace/types";
import { notebookKey } from "@web/workspace/use-notebook-events";
import { SafeMarkdown } from "./safe-markdown";

type ChatMessage = UIMessage<
  never,
  {
    "citation-map": Record<string, CitationRecord>;
    "saved-message": { id: string };
    "retrieval-meta": {
      mode: "context_cache" | "hybrid_rag";
      cachedTokens: number;
      latencyMs: number;
    };
  }
>;

interface History {
  messages: {
    id: string;
    role: "assistant" | "user";
    content: string;
    citations: CitationRecord[];
  }[];
  nextPage: number | null;
}
interface Props {
  id: string;
  detail: NotebookDetail;
  store: WorkspaceStore;
}

function toMessages(history: History): ChatMessage[] {
  return history.messages.map(({ id, role, content, citations }) => ({
    id,
    role,
    parts: [
      { type: "text", text: content },
      {
        type: "data-citation-map",
        data: Object.fromEntries(
          citations.map((citation) => [citation.chunkCode, citation]),
        ),
      },
      ...(role === "assistant"
        ? [{ type: "data-saved-message" as const, data: { id } }]
        : []),
    ],
  }));
}

function textOf(message: ChatMessage) {
  return message.parts
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("");
}

function Answer({
  id,
  message,
  store,
}: {
  id: string;
  message: ChatMessage;
  store: WorkspaceStore;
}) {
  const client = useQueryClient();
  const text = textOf(message);
  const citations =
    message.parts.find((part) => part.type === "data-citation-map")?.data ?? {};
  const savedId = message.parts.find(
    (part) => part.type === "data-saved-message",
  )?.data.id;
  const [feedback, setFeedback] = useState("");
  const save = useMutation({
    mutationFn: () =>
      api(`${notebookUrl(id)}/artifacts`, {
        method: "POST",
        body: JSON.stringify({
          type: "note",
          title:
            text
              .replace(/[#*_[\]]/gu, "")
              .split("\n")[0]
              ?.trim()
              .slice(0, 100) || "Chat note",
          sourceMessageId: savedId,
        }),
      }),
    onSuccess: () => {
      setFeedback("Saved to Studio.");
      void client.invalidateQueries({ queryKey: notebookKey(id) });
    },
    onError: (error) => setFeedback(messageFor(error)),
  });
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback("Copied.");
    } catch {
      setFeedback("Could not copy the answer.");
    }
  }
  return (
    <article
      className="chat-message answer-message"
      aria-label="Assistant answer"
    >
      <div className="answer-label">
        <span className="answer-mark">
          <BookOpen size={15} />
        </span>
        <strong>Notebook Studio</strong>
      </div>
      <SafeMarkdown
        markdown={text}
        citations={citations}
        onInspect={(record) =>
          store.getState().inspect(record.sourceId, record)
        }
      />
      {savedId && (
        <div className="answer-actions">
          <button
            type="button"
            className="button quiet"
            onClick={() => void copy()}
          >
            <Copy size={14} />
            Copy
          </button>
          <button
            type="button"
            className="button quiet"
            disabled={save.isPending || save.isSuccess}
            onClick={() => save.mutate()}
          >
            <NotebookPen size={15} />
            Save to Note
          </button>
          <small role="status">{feedback}</small>
        </div>
      )}
    </article>
  );
}

function ChatReady({
  id,
  detail,
  store,
  history,
}: Props & { history: History }) {
  const base = notebookUrl(id);
  const draft = useStore(store, (state) => state.draft);
  const selected = useStore(store, (state) => state.activeSourceIds);
  const strict = useStore(store, (state) => state.strictGrounding);
  const [nextPage, setNextPage] = useState(history.nextPage);
  const [initial] = useState(() => toMessages(history));
  const [transport] = useState(
    () =>
      new DefaultChatTransport<ChatMessage>({
        api: `${base}/chat`,
        prepareSendMessagesRequest: ({ messages, body }) => ({
          body: {
            ...body,
            messages: messages.slice(-40).flatMap((message) => {
              const text = textOf(message).trim();
              return text && message.role !== "system"
                ? [{ role: message.role, content: text.slice(0, 8000) }]
                : [];
            }),
          },
        }),
      }),
  );
  const {
    messages,
    sendMessage,
    setMessages,
    status,
    stop,
    error,
    clearError,
  } = useChat<ChatMessage>({ id, transport, messages: initial });
  const list = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const busy = status === "streaming" || status === "submitted";
  useEffect(() => {
    if (follow.current && list.current)
      list.current.scrollTop = list.current.scrollHeight;
  }, [messages]);
  const older = useMutation({
    mutationFn: (page: number) => api<History>(`${base}/messages?page=${page}`),
    onSuccess: (olderHistory) => {
      follow.current = false;
      const scroll = list.current;
      const before = scroll?.scrollHeight ?? 0;
      setMessages((current) => [...toMessages(olderHistory), ...current]);
      setNextPage(olderHistory.nextPage);
      requestAnimationFrame(() => {
        if (scroll) scroll.scrollTop += scroll.scrollHeight - before;
      });
    },
  });
  const sources = detail.sources.filter(
    ({ id, status }) => selected.has(id) && status === "ready",
  );
  const activeTokens = sources.reduce(
    (sum, source) => sum + source.tokenCount,
    0,
  );
  const limit = detail.tokenThreshold ?? 200_000;
  const starters = [
    ...new Set(
      sources.flatMap(({ suggestedQuestions }) => suggestedQuestions ?? []),
    ),
  ].slice(0, 3);

  function submit(event?: FormEvent<HTMLFormElement>) {
    event?.preventDefault();
    const text = draft.trim();
    if (!text || busy || !sources.length) return;
    clearError();
    follow.current = true;
    store.getState().setDraft("");
    void sendMessage(
      { text },
      {
        body: {
          activeSourceIds: sources.map(({ id }) => id),
          strictGrounding: strict,
        },
      },
    );
  }

  return (
    <>
      <div
        className="pane-scroll chat-scroll"
        ref={list}
        onScroll={(event) => {
          const element = event.currentTarget;
          follow.current =
            element.scrollHeight - element.scrollTop - element.clientHeight <
            96;
        }}
      >
        {messages.length ? (
          <div className="chat-thread">
            {nextPage && (
              <button
                type="button"
                className="button quiet"
                disabled={older.isPending || busy}
                onClick={() => older.mutate(nextPage)}
              >
                Load older messages
              </button>
            )}
            {older.error && (
              <p role="alert" className="inline-error">
                {messageFor(older.error)}
              </p>
            )}
            {messages.map((message) =>
              message.role === "user" ? (
                <article
                  key={message.id}
                  className="chat-message user-message"
                  aria-label="Your message"
                >
                  {textOf(message)}
                </article>
              ) : (
                <Answer
                  key={message.id}
                  id={id}
                  message={message}
                  store={store}
                />
              ),
            )}
            {status === "submitted" && (
              <p className="thinking" role="status">
                Reading selected sources…
              </p>
            )}
          </div>
        ) : (
          <div className="chat-welcome">
            <span className="welcome-icon">
              <BookOpen size={28} />
            </span>
            <h2>{detail.notebook.title}</h2>
            <p>
              {detail.notebook.description ??
                "Ask questions about your sources and follow citations back to the evidence."}
            </p>
            {sources.length > 0 && (
              <div className="starter-list">
                {(starters.length
                  ? starters
                  : [
                      "Summarize the key findings.",
                      "What questions remain unanswered?",
                    ]
                ).map((question) => (
                  <button
                    key={question}
                    className="button"
                    type="button"
                    onClick={() => store.getState().ask(question)}
                  >
                    {question}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
      <div className="composer-area">
        {error && (
          <p className="inline-error" role="alert">
            The answer could not be completed. Try asking again.
          </p>
        )}
        <form className="composer" onSubmit={submit}>
          <textarea
            aria-label="Ask a question"
            placeholder={
              sources.length
                ? `Ask across ${sources.length} selected ${sources.length === 1 ? "source" : "sources"}…`
                : "Select a ready source to ask a question"
            }
            maxLength={8000}
            value={draft}
            rows={2}
            onChange={(event) => store.getState().setDraft(event.target.value)}
            onKeyDown={(event) => {
              if (
                event.key === "Enter" &&
                !event.shiftKey &&
                !event.nativeEvent.isComposing
              ) {
                event.preventDefault();
                submit();
              }
            }}
          />
          <div className="composer-controls">
            <label className="check-label">
              <input
                type="checkbox"
                checked={strict}
                onChange={(event) =>
                  store.getState().setGrounding(event.target.checked)
                }
              />
              Strict grounding
            </label>
            <span className="composer-mode">
              {activeTokens >= limit
                ? "Hybrid Search Mode"
                : "Full-Context Mode"}{" "}
              <span>
                · {activeTokens.toLocaleString()}
                {activeTokens < limit
                  ? ` / ${limit.toLocaleString()}`
                  : ""}{" "}
                tokens
              </span>
            </span>
            {busy ? (
              <button
                className="button icon-button"
                type="button"
                aria-label="Stop response"
                onClick={() => void stop()}
              >
                <Square size={15} />
              </button>
            ) : (
              <button
                className="button primary icon-button"
                aria-label="Send question"
                disabled={!draft.trim() || !sources.length}
              >
                <ArrowUp size={18} />
              </button>
            )}
          </div>
        </form>
      </div>
    </>
  );
}

export function ChatPane(props: Props) {
  const history = useQuery({
    queryKey: ["notebook-messages", props.id],
    queryFn: () => api<History>(`${notebookUrl(props.id)}/messages`),
  });
  return (
    <>
      <header className="pane-heading">
        <div className="pane-title">
          <MessageSquare size={18} />
          <h2>Chat</h2>
        </div>
      </header>
      {history.data ? (
        <ChatReady {...props} history={history.data} />
      ) : (
        <div
          className="panel-empty"
          role={history.isError ? "alert" : "status"}
        >
          {history.isError
            ? messageFor(history.error)
            : "Loading conversation…"}
          {history.isError && (
            <button className="button" onClick={() => void history.refetch()}>
              Retry
            </button>
          )}
        </div>
      )}
    </>
  );
}
