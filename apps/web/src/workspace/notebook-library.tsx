"use client";

import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ArrowRight, BookOpen, Layers3, LogOut, Plus } from "lucide-react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { api, messageFor, WorkspaceRequestError } from "./api";
import type { Notebook } from "./types";

const libraryKey = ["notebooks"];

function SignIn({ onSignedIn }: { onSignedIn(): void }) {
  const [register, setRegister] = useState(false);
  const action = useMutation({
    mutationFn: (body: Record<string, string>) =>
      api(`/api/auth/${register ? "sign-up" : "sign-in"}/email`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    onSuccess: onSignedIn,
  });
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    action.mutate(
      Object.fromEntries(
        [...new FormData(event.currentTarget)].map(([key, value]) => [
          key,
          String(value),
        ]),
      ),
    );
  }
  return (
    <main className="auth-layout">
      <section className="auth-card">
        <Brand />
        <h1>
          {register ? "Create your account" : "Sign in to your notebooks"}
        </h1>
        <form onSubmit={submit} className="stack">
          {register && (
            <label>
              Name
              <input name="name" autoComplete="name" required />
            </label>
          )}
          <label>
            Email
            <input type="email" name="email" autoComplete="email" required />
          </label>
          <label>
            Password
            <input
              type="password"
              name="password"
              autoComplete={register ? "new-password" : "current-password"}
              minLength={register ? 12 : undefined}
              required
            />
          </label>
          {action.error && (
            <p role="alert" className="inline-error">
              {messageFor(action.error)}
            </p>
          )}
          <button className="button primary" disabled={action.isPending}>
            {register ? "Create account" : "Sign in"}
          </button>
        </form>
        <button
          type="button"
          className="button quiet"
          onClick={() => {
            action.reset();
            setRegister(!register);
          }}
        >
          {register ? "Use an existing account" : "Create an account"}
        </button>
      </section>
    </main>
  );
}

export function Brand() {
  return (
    <div className="brand">
      <span className="brand-mark">
        <Layers3 size={19} aria-hidden="true" />
      </span>{" "}
      Notebook Studio
    </div>
  );
}

export function NotebookLibrary() {
  const client = useQueryClient();
  const router = useRouter();
  const [creating, setCreating] = useState(false);
  const notebooks = useQuery({
    queryKey: libraryKey,
    queryFn: () => api<{ notebooks: Notebook[] }>("/api/notebooks"),
  });
  const create = useMutation({
    mutationFn: (title: string) =>
      api<{ notebook: Notebook }>("/api/notebooks", {
        method: "POST",
        body: JSON.stringify({ title }),
      }),
    onSuccess: ({ notebook }) => {
      void client.invalidateQueries({ queryKey: libraryKey });
      router.push(`/notebooks/${notebook.id}`);
    },
  });
  const signOut = useMutation({
    mutationFn: () => api("/api/auth/sign-out", { method: "POST", body: "{}" }),
    onSuccess: () => {
      client.clear();
      void notebooks.refetch();
    },
  });
  if (
    notebooks.error instanceof WorkspaceRequestError &&
    notebooks.error.status === 401
  )
    return (
      <SignIn
        onSignedIn={() => {
          void notebooks.refetch();
        }}
      />
    );
  return (
    <main className="library">
      <header className="library-bar">
        <Brand />
        {notebooks.data && (
          <button
            type="button"
            className="button quiet"
            onClick={() => signOut.mutate()}
            disabled={signOut.isPending}
          >
            <LogOut size={16} /> Sign out
          </button>
        )}
      </header>
      <section className="library-content">
        <div className="library-heading">
          <div>
            <h1>Your notebooks</h1>
            <p>
              Collect sources, explore their findings, and save what you learn.
            </p>
          </div>
          <button
            className="button primary"
            onClick={() => setCreating(!creating)}
          >
            <Plus size={18} /> New notebook
          </button>
        </div>
        {creating && (
          <form
            className="library-create"
            onSubmit={(event) => {
              event.preventDefault();
              const name = new FormData(event.currentTarget).get("title");
              if (typeof name === "string" && name.trim())
                create.mutate(name.trim());
            }}
          >
            <label>
              Notebook title
              <input name="title" maxLength={120} required />
            </label>
            <button className="button primary" disabled={create.isPending}>
              Create notebook
            </button>
            <button
              className="button quiet"
              type="button"
              onClick={() => setCreating(false)}
            >
              Cancel
            </button>
          </form>
        )}
        {(create.error || signOut.error) && (
          <p role="alert" className="inline-error">
            {messageFor(create.error ?? signOut.error)}
          </p>
        )}
        {notebooks.isPending && (
          <p className="muted" role="status">
            Loading notebooks…
          </p>
        )}
        {notebooks.isError && (
          <p role="alert" className="inline-error">
            {messageFor(notebooks.error)}{" "}
            <button
              className="button quiet"
              onClick={() => void notebooks.refetch()}
            >
              Retry
            </button>
          </p>
        )}
        {notebooks.data?.notebooks.length === 0 && (
          <div className="library-empty">
            <BookOpen size={30} />
            <h2>Start a notebook</h2>
            <button className="button" onClick={() => setCreating(true)}>
              <Plus size={16} /> New notebook
            </button>
          </div>
        )}
        <div className="notebook-list">
          {notebooks.data?.notebooks.map((notebook) => (
            <Link
              className="notebook-tile"
              href={`/notebooks/${notebook.id}`}
              key={notebook.id}
            >
              <span className="tile-icon">
                <BookOpen size={21} />
              </span>
              <div>
                <h2>{notebook.title}</h2>
                {notebook.description && <p>{notebook.description}</p>}
              </div>
              <ArrowRight size={17} />
            </Link>
          ))}
        </div>
      </section>
    </main>
  );
}
