"use client";

import * as HoverCard from "@radix-ui/react-hover-card";
import type { CitationRecord } from "@repo/shared/types";

export function timestamp(seconds: number) {
  return `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;
}

export function citationLocation(record: CitationRecord) {
  if (record.pageNumber !== null) return `Page ${record.pageNumber}`;
  if (record.timestampStart !== null) return timestamp(record.timestampStart);
  return "Source passage";
}

export function CitationBadge({
  number,
  record,
  onInspect,
}: {
  number: number;
  record: CitationRecord;
  onInspect(record: CitationRecord): void;
}) {
  return (
    <HoverCard.Root openDelay={220} closeDelay={100}>
      <HoverCard.Trigger asChild>
        <button
          type="button"
          className="citation-badge"
          aria-label={`Citation ${number}, ${record.sourceTitle}, ${citationLocation(record)}`}
          onClick={() => onInspect(record)}
        >
          [{number}]
        </button>
      </HoverCard.Trigger>
      <HoverCard.Portal>
        <HoverCard.Content
          className="citation-preview"
          side="top"
          sideOffset={7}
          collisionPadding={12}
        >
          <strong>{record.sourceTitle}</strong>
          <span>{citationLocation(record)}</span>
          <p>{record.excerpt.slice(0, 200)}</p>
        </HoverCard.Content>
      </HoverCard.Portal>
    </HoverCard.Root>
  );
}
