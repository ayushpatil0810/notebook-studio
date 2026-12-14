import { randomUUID } from "node:crypto";
import { expect, test, type Page } from "@playwright/test";

function reportPdf() {
  const text =
    "BT /F1 14 Tf 66 700 Td (The coastal survey measured 47 stations.) Tj ET";
  const objects = [
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Resources << /Font << /F1 4 0 R >> >> /Contents 5 0 R >>",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>",
    `<< /Length ${text.length} >>\nstream\n${text}\nendstream`,
  ];
  let file = "%PDF-1.4\n";
  const positions = objects.map((object, index) => {
    const offset = file.length;
    file += `${index + 1} 0 obj\n${object}\nendobj\n`;
    return offset;
  });
  const xref = file.length;
  file += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
  file += positions
    .map((position) => `${String(position).padStart(10, "0")} 00000 n \n`)
    .join("");
  file += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`;
  return Buffer.from(file);
}

async function createNotebook(page: Page, title: string) {
  await page.goto("/");
  await page.getByRole("button", { name: "Create an account" }).click();
  await page.getByLabel("Name").fill("Browser fixture");
  await page.getByLabel("Email").fill(`phase7-${randomUUID()}@example.test`);
  await page.getByLabel("Password").fill(randomUUID());
  await page
    .getByRole("button", { name: "Create account", exact: true })
    .click();
  await expect(
    page.getByRole("heading", { name: "Your notebooks" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "New notebook", exact: true })
    .first()
    .click();
  await page.getByLabel("Notebook title").fill(title);
  await page
    .getByRole("button", { name: "Create notebook", exact: true })
    .click();
  await expect(page).toHaveURL(/\/notebooks\/[a-f0-9-]+$/u);
  return page.url().split("/").at(-1) ?? "";
}

async function addMarkdown(page: Page, title: string, text: string) {
  await page
    .locator(".sources-toolbar")
    .getByRole("button", { name: "Add source" })
    .click();
  const modal = page.getByRole("dialog", { name: "Add a source" });
  await modal.getByRole("button", { name: "Paste text" }).click();
  await modal.getByLabel("Title", { exact: true }).fill(title);
  await modal.getByLabel("Markdown or text").fill(text);
  await modal.getByRole("button", { name: "Add source", exact: true }).click();
  await expect(modal).toBeHidden();
  await expect(
    page.getByRole("checkbox", { name: `Select ${title}` }),
  ).toBeChecked();
}

test.afterEach(async ({ page }) => {
  const match = /\/notebooks\/([a-f0-9-]+)$/u.exec(page.url());
  if (match?.[1]) await page.request.delete(`/api/notebooks/${match[1]}`);
});

test("uploads sources, receives SSE status, and opens a live verified PDF citation", async ({
  page,
}, info) => {
  const notebook = await createNotebook(page, "Coastal station research");
  await expect(page.locator('.live-marker[data-live="true"]')).toBeVisible();

  await page
    .locator(".sources-toolbar")
    .getByRole("button", { name: "Add source" })
    .click();
  const upload = page.getByRole("dialog", { name: "Add a source" });
  await upload.getByLabel("Choose source file").setInputFiles({
    name: "coastal-report.pdf",
    mimeType: "application/pdf",
    buffer: reportPdf(),
  });
  const put = page.waitForResponse(
    (response) =>
      response.request().method() === "PUT" &&
      response.url().includes("/quarantine/") &&
      response.ok(),
  );
  await upload.getByRole("button", { name: "Add source", exact: true }).click();
  await put;
  await expect(upload).toBeHidden();
  const pdf = page.getByRole("checkbox", { name: "Select coastal-report.pdf" });
  await expect(pdf).toBeChecked();
  const pdfId = await page
    .locator(".source-row")
    .filter({ has: pdf })
    .getAttribute("data-source-id");
  await addMarkdown(
    page,
    "Background notes",
    "Other background material for this notebook.",
  );
  const notes = page.getByRole("checkbox", { name: "Select Background notes" });
  await page.getByRole("checkbox", { name: /Select all/u }).uncheck();
  await expect(pdf).not.toBeChecked();
  await expect(notes).not.toBeChecked();
  await pdf.check();
  await expect(notes).not.toBeChecked();

  const sent: string[][] = [];
  const imageRequests: string[] = [];
  page.on("request", (request) => {
    if (request.url().includes("image-exfil.example.test"))
      imageRequests.push(request.url());
  });
  await page.route(`**/api/notebooks/${notebook}/chat`, async (route) => {
    const body = route.request().postDataJSON() as {
      activeSourceIds: string[];
    };
    sent.push(body.activeSourceIds);
    const response = await route.fetch();
    const stream = (await response.text())
      .split("\n")
      .flatMap((line) => {
        if (!line.startsWith("data: {")) return [line];
        const part = JSON.parse(line.slice(6)) as { type: string; id?: string };
        if (part.type !== "text-end") return [line];
        return [
          `data: ${JSON.stringify({ type: "text-delta", id: part.id, delta: "\n\n![blocked](https://image-exfil.example.test/private)" })}`,
          "",
          line,
        ];
      })
      .join("\n");
    await route.fulfill({
      status: response.status(),
      contentType: "text/event-stream",
      headers: { "x-vercel-ai-ui-message-stream": "v1" },
      body: stream,
    });
  });
  await page
    .getByRole("textbox", { name: "Ask a question" })
    .fill("How many stations did the coastal survey measure?");
  await page.getByRole("button", { name: "Send question" }).click();
  await expect(
    page.getByRole("article", { name: "Assistant answer" }),
  ).toContainText("47 stations");
  expect(sent).toEqual([[pdfId]]);
  await expect(
    page.getByRole("article", { name: "Assistant answer" }).locator("img"),
  ).toHaveCount(0);
  expect(imageRequests).toEqual([]);
  const citation = page.getByRole("button", {
    name: /Citation 1, coastal-report\.pdf, Page 1/u,
  });
  await citation.hover();
  await expect(page.locator(".citation-preview")).toContainText(
    "The coastal survey measured 47 stations",
  );
  await citation.click();
  await expect(page.getByRole("img", { name: "PDF page 1" })).toBeVisible();
  await expect(
    page.locator("[data-citation-highlight='true']").first(),
  ).toBeVisible();
  await page.screenshot({ path: info.outputPath("workspace-pdf.png") });
  await page.getByRole("button", { name: "Back to source list" }).click();

  await page.getByRole("button", { name: "Save to Note" }).click();
  await expect(page.getByText("Saved to Studio.")).toBeVisible();
  await page.locator(".artifact-open").filter({ hasText: "Note" }).click();
  const note = page.getByRole("dialog", { name: "Edit note" });
  await note.getByLabel("Note title").fill("Survey follow-up");
  await note
    .getByLabel("Note Markdown")
    .fill("Follow-up: verify the coastal station records.");
  await note.getByRole("button", { name: "Convert to Source" }).click();
  await expect(note.getByText("Added to Sources.")).toBeVisible();
  await note.getByRole("button", { name: "Close dialog" }).click();
  await expect(
    page.getByRole("checkbox", { name: "Select Survey follow-up" }),
  ).toBeChecked();
});

test("opens the generated Studio viewers and synchronizes the audio transcript", async ({
  page,
}, info) => {
  await createNotebook(page, "Coastal survey studio");
  await addMarkdown(
    page,
    "Survey reference",
    "The coastal survey measured 47 stations in Q1.",
  );
  const studio = page.getByRole("region", { name: "Studio" });
  for (const [action, title, expected] of [
    ["FAQ", "Survey FAQ", "How many stations?"],
    ["Timeline", "Survey timeline", "Coastal survey"],
    ["Study Guide", "Survey study guide", "What did the team measure?"],
    ["Mind Map", "Survey mind map", "Explore a topic"],
  ]) {
    await studio.getByRole("button", { name: action, exact: true }).click();
    const row = studio
      .locator(".artifact-open")
      .filter({ hasText: title === "Survey mind map" ? "Mind Map" : title })
      .first();
    await expect(row).toBeEnabled();
    await row.click();
    const dialog = page.getByRole("dialog");
    if (action === "Mind Map") {
      await expect(dialog.getByLabel(expected)).toBeVisible();
      await dialog.getByLabel(expected).selectOption("sample");
      await expect(
        dialog.getByText("47 stations.", { exact: true }),
      ).toBeVisible();
    } else {
      await expect(dialog.getByText(expected, { exact: true })).toBeVisible();
    }
    await dialog.getByRole("button", { name: "Close dialog" }).click();
  }
  await studio.getByRole("button", { name: "Generate audio" }).click();
  const row = studio
    .locator(".artifact-open")
    .filter({ hasText: "Coastal audio briefing" });
  await expect(row).toBeEnabled();
  await row.click();
  const dialog = page.getByRole("dialog", { name: "Coastal audio briefing" });
  await expect(
    dialog.getByRole("heading", { name: "Transcript" }),
  ).toBeVisible();
  await expect(dialog.getByLabel("Audio waveform")).toBeVisible();
  await dialog.getByRole("button", { name: "Seek to Sam at 0:01" }).click();
  await expect(
    dialog.locator('.overview-transcript article[data-active="true"]'),
  ).toContainText("Sam");
  await dialog.getByLabel("Playback speed").selectOption("1.5");
  await expect(
    dialog.getByRole("link", { name: "Download audio overview" }),
  ).toHaveAttribute("href", /X-Amz-Signature/u);
  await page.screenshot({ path: info.outputPath("workspace-audio.png") });
});

test("uses mobile workspace tabs without losing selection", async ({
  page,
}, info) => {
  await page.setViewportSize({ width: 390, height: 820 });
  await createNotebook(page, "Mobile notebook");
  await expect(page.getByRole("link", { name: "Notebooks" })).toBeVisible();
  const navigation = page.getByRole("navigation", {
    name: "Workspace sections",
  });
  await expect(
    navigation.getByRole("button", { name: "Chat", exact: true }),
  ).toHaveAttribute("aria-pressed", "true");
  await navigation
    .getByRole("button", { name: "Sources", exact: true })
    .click();
  await expect(page.getByRole("region", { name: "Sources" })).toBeVisible();
  await addMarkdown(
    page,
    "Mobile source",
    "The mobile fixture has a ready source.",
  );
  await page.getByRole("checkbox", { name: "Select Mobile source" }).uncheck();
  await navigation.getByRole("button", { name: "Studio", exact: true }).click();
  await expect(
    page.getByRole("button", { name: "Generate audio" }),
  ).toBeDisabled();
  await navigation
    .getByRole("button", { name: "Sources", exact: true })
    .click();
  await expect(
    page.getByRole("checkbox", { name: "Select Mobile source" }),
  ).not.toBeChecked();
  await expect
    .poll(() => page.evaluate(() => document.documentElement.scrollWidth))
    .toBe(390);
  await page.screenshot({ path: info.outputPath("workspace-mobile.png") });
});
