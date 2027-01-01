import { readFile } from "node:fs/promises";

import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";

import { test } from "./csp.ts";
import { documentsWritten, modelScripts } from "./model-scripts.ts";
import { peopleIn } from "./people.ts";

// What an agent writes for a person to keep: a document, a spreadsheet and
// slides, each a line of the card under the answer, saved as the Office file it is for,
// which the page makes itself, under its own Content Security Policy
// (csp.ts), and read over the whole window, where a change is its next
// version. What the files hold, whatever is written in them, is the unit
// tests' (apps/web/src/chat/documents/files.test.ts); what a change may
// touch is core's (apps/core/test/chat-documents.test.ts).

/** The part named `part` of the file `button` saves. */
const saved = async (
  page: Page,
  button: Locator,
  part: string
): Promise<{ name: string; text: string }> => {
  const [download] = await Promise.all([
    page.waitForEvent("download"),
    button.click(),
  ]);
  const files = unzipSync(await readFile(await download.path()));
  return {
    name: download.suggestedFilename(),
    text: strFromU8(files[part] ?? new Uint8Array()),
  };
};

test("a person gets a document, a spreadsheet and slides, saves each as its file, and reads the change they asked for", async ({
  pageOf,
}) => {
  const { user } = peopleIn("chatDocuments");
  const page = await pageOf(user);
  await page.goto("/");
  await page
    .getByLabel("Your question")
    .fill(modelScripts.writesDocuments.opener);
  await page.getByRole("button", { name: "Send", exact: true }).click();

  const messages = page.getByRole("log", { name: "Messages" });
  const card = (title: string) =>
    messages.getByRole("region", { name: `Document: ${title}` });
  await expect(card(documentsWritten.slides)).toBeVisible({ timeout: 30_000 });
  await expect(messages.getByText("The move comes to")).toBeVisible();

  const word = await saved(
    page,
    card(documentsWritten.plan).getByRole("button", {
      name: "Download as Word",
    }),
    "word/document.xml"
  );
  expect(word.name).toBe("Opening-the-Utrecht-office.docx");
  expect(word.text).toContain("5 March 2027");
  const excel = await saved(
    page,
    card(documentsWritten.budget).getByRole("button", {
      name: "Download as Excel",
    }),
    "xl/worksheets/sheet1.xml"
  );
  expect(excel.text).toContain("<f>SUM(D2:D4)</f><v>10780</v>");
  const slides = await saved(
    page,
    card(documentsWritten.slides).getByRole("button", {
      name: "Download as PowerPoint",
    }),
    "ppt/slides/slide1.xml"
  );
  expect(slides.text).toContain("We open in Utrecht on 5 March");

  // Open over the whole window, and closed again to ask for a change.
  const reader = page.getByRole("dialog", { name: documentsWritten.plan });
  await card(documentsWritten.plan)
    .getByRole("button", { name: "Open the document" })
    .click();
  await expect(
    reader.locator("section.docx").getByText("We open on 5 March 2027")
  ).toBeVisible();

  // The chat's other documents are beside it: the sheet in a grid to choose cells in, the slides drawn.
  await reader.getByRole("button", { name: documentsWritten.budget }).click();
  const budget = page.getByRole("dialog", { name: documentsWritten.budget });
  await expect(budget.locator("canvas").first()).toBeVisible();

  // The sheet the person went to is the one saved as CSV, also once its document's tab is pressed again and the grid is drawn anew.
  const sheetTab = budget.locator('[data-u-comp="slide-tab-item"]', {
    hasText: "Suppliers",
  });
  await sheetTab.click();
  await budget.getByRole("button", { name: documentsWritten.budget }).click();
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(budget.locator("canvas")).toHaveCount(0);
  await page.setViewportSize({ width: 1280, height: 720 });
  await expect(sheetTab).toHaveAttribute("aria-selected", "true");
  await budget.getByRole("button", { name: "Other files" }).click();
  const [csv] = await Promise.all([
    page.waitForEvent("download"),
    page.getByRole("menuitem", { name: "Download as CSV" }).click(),
  ]);
  expect(csv.suggestedFilename()).toBe("Utrecht-office-budget-Suppliers.csv");
  await budget.getByRole("button", { name: documentsWritten.slides }).click();
  const deck = page.getByRole("dialog", { name: documentsWritten.slides });
  await expect(
    deck
      .getByRole("region", { name: "Slide 1 of" })
      .getByText("We open in Utrecht on 5 March")
  ).toBeVisible();
  await deck.getByRole("button", { name: documentsWritten.plan }).click();
  await reader.getByRole("button", { name: "Back to the chat" }).click();
  await expect(reader).toBeHidden();
  await page
    .getByRole("textbox", { name: "Ask Grasp" })
    .fill("Make it a week later.");
  await page.getByRole("button", { name: "Send", exact: true }).click();

  // The newest card opens the change, which says what it changed.
  await expect(messages.getByText("Nothing else changed")).toBeVisible({
    timeout: 30_000,
  });
  await card(documentsWritten.plan)
    .last()
    .getByRole("button", { name: "Open the document" })
    .click();
  await expect(reader.getByText("We open on 12 March 2027")).toBeVisible();
  await expect(reader.getByText(documentsWritten.changed)).toBeVisible();
  await reader.getByRole("button", { name: "What changed" }).click();
  await expect(reader.getByText("Removed: 5")).toBeVisible();
  await reader.getByLabel("Version").selectOption("Version 1");
  await expect(reader.getByText("We open on 5 March 2027")).toBeVisible();
});
