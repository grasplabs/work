import { readFile } from "node:fs/promises";

import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";
import { strFromU8, unzipSync } from "fflate";

import { test } from "./csp.ts";
import { fakeModelGoesOn } from "./model-fake.ts";
import { documentsWritten, modelScripts } from "./model-scripts.ts";
import { peopleIn } from "./people.ts";

// What an agent writes for a person to keep: a document, a spreadsheet and
// slides, each a line of the card under the answer, saved as the Office file it is for,
// which the page makes itself, under its own Content Security Policy
// (csp.ts), and read beside the sidebar, with the chat going on over its
// foot, where a change is its next version. What the files hold, whatever is written in them, is the unit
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
  // Its words show while they come, before there is a document to open.
  const coming = messages.locator('[data-slot="document-coming"]');
  const open = card(documentsWritten.plan).getByRole("button", {
    name: "Open the document",
  });
  try {
    await expect(coming).toContainText("We open on 5 March 2027", {
      timeout: 30_000,
    });
    await expect(open).toHaveCount(0);
  } finally {
    await fakeModelGoesOn();
  }
  await expect(open).toBeVisible({ timeout: 30_000 });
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

  // Open beside the sidebar, which stays in use.
  const reader = page.getByRole("dialog", { name: documentsWritten.plan });
  const chatOver = page.getByRole("region", {
    name: "Chat about this document",
  });
  const fileOf = (title: string) => page.getByRole("dialog", { name: title });
  /** Goes from the document `from` to `to`, by the menu behind its file's name. */
  const goes = async (from: string, file: string, to: string) => {
    await fileOf(from).getByRole("button", { name: file, exact: true }).click();
    await page
      .getByRole("menu", { name: file })
      .getByRole("menuitemradio", { name: to })
      .click();
  };
  const files = {
    plan: `${documentsWritten.plan}.docx`,
    budget: `${documentsWritten.budget}.xlsx`,
    slides: `${documentsWritten.slides}.pptx`,
  };
  await card(documentsWritten.plan)
    .getByRole("button", { name: "Open the document" })
    .click();
  await expect(
    reader.locator("section.docx").getByText("We open on 5 March 2027")
  ).toBeVisible();
  const souls = page.getByRole("link", { name: "Souls" }).first();
  await souls.click({ trial: true });

  // The chat's other documents are behind its name: the sheet in a grid to choose cells in, the slides drawn.
  await goes(documentsWritten.plan, files.plan, files.budget);
  const budget = fileOf(documentsWritten.budget);
  await expect(budget.locator("canvas").first()).toBeVisible();

  // The sheet the person went to is the one saved as CSV, also once its document is chosen again and the grid is drawn anew.
  const sheetTab = budget.locator('[data-u-comp="slide-tab-item"]', {
    hasText: "Suppliers",
  });
  await sheetTab.click();
  await goes(documentsWritten.budget, files.budget, files.budget);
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
  await goes(documentsWritten.budget, files.budget, files.slides);
  const deck = fileOf(documentsWritten.slides);
  await expect(
    deck
      .getByRole("region", { name: "Slide 1 of" })
      .getByText("We open in Utrecht on 5 March")
  ).toBeVisible();
  await goes(documentsWritten.slides, files.slides, files.plan);

  // Asked over the document, the change comes to it as it stands there, and the chat says so.
  await expect(chatOver.getByText(files.plan, { exact: true })).toBeVisible();
  await chatOver.getByRole("textbox").fill("Make it a week later.");
  await chatOver.getByRole("button", { name: "Send", exact: true }).click();
  await expect(reader.getByText("We open on 12 March 2027")).toBeVisible({
    timeout: 30_000,
  });
  await expect(reader.getByText(documentsWritten.changed)).toBeVisible();
  await chatOver.getByRole("button", { name: "Show the chat" }).click();
  const thread = chatOver.getByRole("log", { name: "Messages" });
  await expect(thread.getByText("Nothing else changed")).toBeVisible();
  await expect(thread.getByRole("button", { name: files.plan })).toBeVisible();

  // One step back at a time: the chat folds, then the document closes.
  await page.keyboard.press("Escape");
  await expect(thread).toBeHidden();
  await expect(reader).toBeVisible();
  await reader.getByRole("button", { name: "What changed" }).click();
  await expect(reader.getByText("Removed: 5")).toBeVisible();
  await reader.getByLabel("Version").selectOption("Version 1");
  await expect(reader.getByText("We open on 5 March 2027")).toBeVisible();
  await reader.getByRole("button", { name: "Close", exact: true }).click();
  await expect(reader).toBeHidden();
  await expect(messages.getByText("Nothing else changed")).toBeVisible();

  // The same two steps back from a button in the chat over it.
  const opens = card(documentsWritten.plan)
    .last()
    .getByRole("button", { name: "Open the document" });
  await opens.click();
  const shows = chatOver.getByRole("button", { name: "Show the chat" });
  await shows.click();
  await thread.getByRole("button", { name: files.plan }).focus();
  await page.keyboard.press("Escape");
  await expect(shows).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(reader).toBeHidden();

  // Elsewhere in the app, the document is gone.
  await opens.click();
  await expect(reader).toBeVisible();
  await souls.click();
  await expect(reader).toBeHidden();
});
