import { describe, expect, it, vi } from "vitest";
import { scanDocumentSegments, scrubDocumentText } from "./sanitizer.js";

describe("ingestion text sanitization", () => {
  it("removes directional, zero-width, tag block, hidden HTML and comments", () => {
    const source =
      "# Ｗｅｌｃｏｍｅ\u202e\u200b\u{e0061}\r\n\r\nVisible" +
      "<!-- private --><script>script body</script><div aria-hidden='true'>hidden</div>" +
      "<span style='display: none'>hidden</span><iframe>bad</iframe>";
    expect(scrubDocumentText(source)).toBe("# Welcome\n\nVisible");
  });

  it("preserves Markdown headings, paragraph breaks and table text", () => {
    const source = "## Title\n\n| A | B |\n| -- | -- |\n| 1 | 2 |";
    expect(scrubDocumentText(source)).toBe(source);
  });

  it("redacts flagged passages and rejects a mostly flagged source", async () => {
    const scan = vi.fn(async (texts: readonly string[]) =>
      texts.map((text) => text === "flag me"),
    );
    const flagged = { text: "flag me", page: 2 };
    const result = await scanDocumentSegments(
      [{ text: "safe", page: 1 }, flagged],
      scan,
    );
    expect(result.injectionRisk).toBe("high");
    expect(result.segments).toEqual([
      { text: "safe", page: 1, quarantined: false },
      { text: expect.stringContaining("REDACTED"), page: 2, quarantined: true },
    ]);
    await expect(scanDocumentSegments([flagged], scan)).rejects.toMatchObject({
      code: "GUARDRAIL_BLOCKED",
    });
    await expect(
      scanDocumentSegments([flagged], async () => []),
    ).rejects.toMatchObject({ code: "PROVIDER_UNAVAILABLE" });
  });
});
