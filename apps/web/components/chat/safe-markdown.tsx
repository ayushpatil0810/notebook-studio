"use client";

import { extractDisplayCitations } from "@repo/shared/citations";
import type { CitationRecord } from "@repo/shared/types";
import Markdown from "react-markdown";
import rehypeSanitize from "rehype-sanitize";
import remarkGfm from "remark-gfm";
import { CitationBadge } from "./citation-badge";

const citationLink = /^#cite-(S\d+-C\d+)$/u;

function safeUrl(value: string) {
  if (citationLink.test(value)) return value;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "mailto:"
      ? url.href
      : "";
  } catch {
    return "";
  }
}

export function SafeMarkdown({
  markdown,
  citations,
  onInspect,
}: {
  markdown: string;
  citations?: Readonly<Record<string, CitationRecord>>;
  onInspect?(citation: CitationRecord): void;
}) {
  const { normalizedMarkdown, ordered } = citations
    ? extractDisplayCitations(markdown, citations)
    : { normalizedMarkdown: markdown, ordered: [] };
  return (
    <div className="markdown">
      <Markdown
        skipHtml
        remarkPlugins={[remarkGfm]}
        rehypePlugins={[rehypeSanitize]}
        urlTransform={(url, key) => (key === "href" ? safeUrl(url) : "")}
        components={{
          img: () => null,
          input: ({ checked }) => (
            <input
              type="checkbox"
              disabled
              checked={checked === true}
              aria-label={checked ? "Completed" : "Incomplete"}
            />
          ),
          a: ({ href, children }) => {
            const code = href ? citationLink.exec(href)?.[1] : undefined;
            if (code) {
              const citation = ordered.find(
                ({ chunkCode }) => chunkCode === code,
              );
              return citation && onInspect ? (
                <CitationBadge
                  number={citation.displayNumber}
                  record={citation.record}
                  onInspect={onInspect}
                />
              ) : (
                <>{children}</>
              );
            }
            return href ? (
              <a href={href} rel="noopener noreferrer nofollow" target="_blank">
                {children}
              </a>
            ) : (
              <>{children}</>
            );
          },
        }}
      >
        {normalizedMarkdown}
      </Markdown>
    </div>
  );
}
