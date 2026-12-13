import { describe, expect, it, vi } from "vitest";
import {
  createDocumentScanner,
  scanDocumentSegments,
  scrubDocumentText,
} from "./sanitizer.js";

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

  it("removes invisible character references and preserves visible text after hidden void elements", () => {
    expect(
      scrubDocumentText("time&#x200b;table <meta hidden> visible"),
    ).toMatch(/^timetable\s+visible$/u);
    expect(scrubDocumentText("visible<script>hidden")).toBe("visible");
    expect(scrubDocumentText("<p hidden>hidden<p>visible")).toBe("<p>visible");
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
    expect(scan).toHaveBeenCalledWith(["safe", "flag me"]);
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

  it("validates Azure classifier decisions for a batch", async () => {
    const request = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toContain("/contentsafety/text:shieldPrompt");
      expect(JSON.parse(String(init?.body))).toMatchObject({
        documents: ["one", "two"],
      });
      return Response.json({
        documentsAnalysis: [
          { attackDetected: false },
          { attackDetected: true },
        ],
      });
    });
    const scan = createDocumentScanner(
      {
        GUARDRAIL_PROVIDER: "azure_prompt_shields",
        GUARDRAIL_TIMEOUT_MS: 800,
        NODE_ENV: "test",
        AZURE_CONTENT_SAFETY_ENDPOINT: "https://content-safety.example",
        AZURE_CONTENT_SAFETY_KEY: "fixture-key",
        LAKERA_API_KEY: undefined,
      },
      request,
    );
    await expect(scan(["one", "two"])).resolves.toEqual([false, true]);
    request.mockResolvedValueOnce(Response.json({ documentsAnalysis: [] }));
    await expect(scan(["one", "two"])).rejects.toMatchObject({
      code: "PROVIDER_UNAVAILABLE",
    });
  });
});
