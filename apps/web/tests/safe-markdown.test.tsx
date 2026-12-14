import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import type { CitationRecord } from "@repo/shared/types";
import { SafeMarkdown } from "../components/chat/safe-markdown";

describe("SafeMarkdown", () => {
  it("removes external images, raw HTML, and disallowed link schemes", () => {
    const html = renderToStaticMarkup(
      <SafeMarkdown
        markdown={[
          "![leak](https://image.example.test/private)",
          '<img src="https://example.test/private">',
          "[unsafe](javascript:alert%281%29)",
          "[local](/private)",
          "[docs](https://example.test/docs)",
          "[team](mailto:studio@example.test)",
        ].join("\n\n")}
      />,
    );
    expect(html).not.toContain("<img");
    expect(html).not.toContain("private");
    expect(html).not.toContain("javascript:");
    expect(html).toContain('href="https://example.test/docs"');
    expect(html).toContain('href="mailto:studio@example.test"');
    expect(html).toContain('rel="noopener noreferrer nofollow"');
  });

  it("renders only known citations as accessible numbered buttons", () => {
    const record: CitationRecord = {
      chunkCode: "S1-C1",
      sourceTitle: "Report",
      sourceId: "s",
      chunkId: "c",
      pageNumber: 2,
      startChar: null,
      endChar: null,
      timestampStart: null,
      bbox: null,
      excerpt: "Evidence.",
    };
    const html = renderToStaticMarkup(
      <SafeMarkdown
        markdown="Known [S1-C1]. Unknown [S9-C7]."
        citations={{ "S1-C1": record }}
        onInspect={() => undefined}
      />,
    );
    expect(html).toContain('aria-label="Citation 1, Report, Page 2"');
    expect(html).toContain(">[1]</button>");
    expect(html).not.toContain("S9-C7");
  });
});
