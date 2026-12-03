import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { test } from "./csp.ts";
import { peopleIn } from "./people.ts";
import { expectNoError } from "./said.ts";

// The Inbox's cards worked in place, on the Directions board's sample day
// (/inbox?v=lab): a drafted reply changed, sent and taken back; all the
// replies sent one after another, the one Gmail refuses tried again; the
// meeting moved to a time that runs into others' and moved back; the
// deal's onboarding moved on and back. Then the day (/inbox?v=day): a card
// finished, undone, finished and reopened, the list shown whole and a row
// bringing its card into view, a thumbs down and its why, and Ask in chat.
// Every board shows the same cards, one state for the session, so each
// test works in the first.

/** How long the board may take to show. */
const pageRead = { timeout: 20_000 };

const board = async (page: Page) => {
  await page.goto("/inbox?v=lab");
  await expect(
    page.getByRole("list", { name: "5 replies drafted" }).first()
  ).toBeVisible(pageRead);
};

test("a drafted reply changes in place, sends, and comes back with Undo as it was changed", async ({
  pageOf,
}) => {
  const { admin } = peopleIn("inbox");
  const page = await pageOf(admin);
  await board(page);

  await page
    .getByRole("button", { name: /^Copy of invoice 2024-118/u })
    .first()
    .click();
  const reply = page.getByRole("region", {
    name: "Reply: Re: Copy of invoice 2024-118",
  });
  await expect(reply).toBeVisible();
  await expect(reply.getByText("invoice-2024-118.pdf")).toBeVisible();

  // Its words change in place, and someone joins it.
  const message = reply.getByRole("textbox", { name: "Message" });
  await message.fill("Hi Marieke,\n\nHere it is again, attached.\n\nSanne");
  await reply
    .getByRole("textbox", { name: "Add someone" })
    .first()
    .fill("femke@noordkade.example");
  await reply
    .getByRole("textbox", { name: "Add someone" })
    .first()
    .press("Enter");
  await expect(reply.getByText("Femke", { exact: true })).toBeVisible();

  // Sent, it says so with Undo; taken back, it is the reply as changed.
  await reply.getByRole("button", { name: "Send" }).click();
  await expect(reply.getByText(/^Reply sent/u)).toBeVisible();
  await reply.getByRole("button", { name: "Undo" }).click();
  await expect(reply.getByRole("button", { name: "Send" })).toBeVisible();
  await expect(message).toHaveValue(
    "Hi Marieke,\n\nHere it is again, attached.\n\nSanne"
  );
  await expect(reply.getByText("Femke", { exact: true })).toBeVisible();

  // Escape folds it back into its row.
  await message.press("Escape");
  await expect(reply).toHaveCount(0);
  await expectNoError(page);
});

test("Send all sends the replies one after another, and the one that fails is tried again", async ({
  pageOf,
}) => {
  const { admin } = peopleIn("inbox");
  const page = await pageOf(admin);
  await board(page);
  const list = page.getByRole("list", { name: "5 replies drafted" }).first();

  await page.getByRole("button", { name: "Send all 5" }).first().click();
  await expect(page.getByText("Sending 1 of 5").first()).toBeVisible();
  await expect(page.getByText("Sending 5 of 5").first()).toBeVisible();
  await expect(page.getByText(/^Sending \d of 5$/u)).toHaveCount(0, pageRead);

  // Every one went but Daan's, each with its Undo.
  await expect(list.getByRole("button", { name: "Undo" })).toHaveCount(3);
  await page.getByRole("button", { name: "+2 more" }).first().click();
  await expect(list.getByRole("button", { name: "Undo" })).toHaveCount(4);
  const daan = list
    .getByRole("listitem")
    .filter({ hasText: "Access to the dashboard" });
  await expect(daan.getByText("Not sent")).toBeVisible();

  // Opened, it says why; tried again, it goes.
  await daan
    .getByRole("button", { name: /^Not sent Access to the dashboard/u })
    .click();
  const reply = page.getByRole("region", {
    name: "Reply: Re: Access to the dashboard",
  });
  await expect(reply.getByRole("alert")).toHaveText("Gmail didn't take it.");
  await reply.getByRole("button", { name: "Try again" }).click();
  await expect(reply.getByText(/^Reply sent/u)).toBeVisible();
  // Each row's Undo, and the open reply's own.
  await expect(list.getByRole("button", { name: "Undo" })).toHaveCount(6);
  await expect(page.getByRole("button", { name: /^Send all/u })).toHaveCount(0);
  await expectNoError(page);
});

test("the meeting moves to a time that runs into others', saves, and moves back with Undo", async ({
  pageOf,
}) => {
  const { admin } = peopleIn("inbox");
  const page = await pageOf(admin);
  await board(page);

  await page.getByRole("button", { name: "Move" }).first().click();
  // The move is open on every board at once: one state for the session.
  const change = page
    .getByRole("region", { name: "Event change: Van Dijk renewal" })
    .first();
  await expect(change).toBeVisible();
  // Unchanged, there is nothing to save yet.
  await expect(
    change.getByText("Change the time or the guests first")
  ).toBeVisible();

  await change.getByRole("button", { name: /11:00.* → 11:30/u }).click();
  await page.getByRole("combobox", { name: "Starts" }).click();
  await page.getByRole("option", { name: "12:30" }).click();
  await page.keyboard.press("Escape");
  await expect(change.getByText("Conflicts")).toBeVisible();

  await change.getByRole("button", { name: "Save changes" }).click();
  await expect(change.getByText(/^Event updated/u)).toBeVisible();
  await expect(
    page.getByRole("link", { name: /^12:30.* · 30 min$/u }).first()
  ).toBeVisible();
  // The card's title says the new time too.
  await expect(
    page.getByRole("heading", { name: /^Van Dijk renewal at 12:30/u }).first()
  ).toBeVisible();

  await change.getByRole("button", { name: "Undo" }).click();
  await expect(
    page.getByRole("link", { name: /^11:00.* · 30 min$/u }).first()
  ).toBeVisible();
  await expectNoError(page);
});

test("the deal's onboarding moves to another step, saved to Attio, and back with Undo", async ({
  pageOf,
}) => {
  const { admin } = peopleIn("inbox");
  const page = await pageOf(admin);
  await board(page);
  const steps = page.getByRole("list", { name: "Onboarding" }).first();

  await steps.getByRole("button", { name: /Warehouse live/u }).click();
  const moved = page
    .getByText("Onboarding moved to Warehouse live in Attio.")
    .first();
  await expect(moved).toBeVisible();
  await expect(steps.locator('[aria-current="step"]')).toContainText(
    "Warehouse live"
  );

  await page.getByRole("button", { name: "Undo" }).first().click();
  await expect(moved).toHaveCount(0);
  await expect(steps.locator('[aria-current="step"]')).toContainText(
    "Kick-off"
  );
  await expectNoError(page);
});

test("on the day, a card finishes to its head with Undo and then Reopen, the list keeps step, and a rating stays until pressed again", async ({
  pageOf,
}) => {
  const { admin } = peopleIn("inbox");
  const page = await pageOf(admin);
  await page.goto("/inbox?v=day");
  const stream = page.getByRole("list", { name: "Today's cards" });
  await expect(stream).toBeVisible(pageRead);
  await expect(page.getByRole("heading", { level: 1 })).toHaveText(
    /^Good (?:morning|afternoon|evening) /u
  );
  const list = page.getByRole("list", { name: "What needs you" });

  // The list shows its first rows, then all of them, then the first again.
  const zoom = list.getByRole("button", { name: /^Supplier review at /u });
  await expect(zoom).toBeHidden();
  await page.getByRole("button", { name: /^Show all \d+$/u }).click();
  await expect(zoom).toBeVisible();
  await page.getByRole("button", { name: "Show less" }).click();
  await expect(zoom).toBeHidden();

  // A row brings its card into view.
  const row = list.getByRole("button", {
    name: "Approve Kestrel's contract change",
  });
  await row.click();
  const card = stream.locator('[data-thing="sharepoint"]');
  await expect(card).toBeInViewport();
  await expect(row).toHaveAttribute("aria-current", "true");

  // Done: the card keeps its head, ticked, with what was done and when.
  await card.getByRole("button", { name: "Mark done" }).click();
  await expect(card).toContainText(/Marked done · \d{2}:\d{2}/u);
  await expect(card.getByRole("button", { name: "Mark done" })).toHaveCount(0);
  // Undo for a moment brings the whole card back.
  await card.getByRole("button", { name: "Undo" }).click();
  await expect(card.getByRole("button", { name: "Mark done" })).toBeVisible();
  // Done again, and after the moment Reopen does the same.
  await card.getByRole("button", { name: "Mark done" }).click();
  await expect(card.getByRole("button", { name: "Reopen" })).toBeVisible({
    timeout: 10_000,
  });
  await card.getByRole("button", { name: "Reopen" }).click();
  await expect(card.getByRole("button", { name: "Mark done" })).toBeVisible();

  // A rating stays pressed until pressed again; up and down exclude each other.
  await card.hover();
  const useful = card.getByRole("button", { name: "Useful", exact: true });
  const notUseful = card.getByRole("button", { name: "Not useful" });
  await notUseful.click();
  await expect(notUseful).toHaveAttribute("aria-pressed", "true");
  await useful.click();
  await expect(useful).toHaveAttribute("aria-pressed", "true");
  await expect(notUseful).toHaveAttribute("aria-pressed", "false");
  await useful.click();
  await expect(useful).toHaveAttribute("aria-pressed", "false");
  await expectNoError(page);
});

test("on the day, Ask in chat opens the chat with that card's question", async ({
  pageOf,
}) => {
  const { admin } = peopleIn("inbox");
  const page = await pageOf(admin);
  await page.goto("/inbox?v=day");
  const stream = page.getByRole("list", { name: "Today's cards" });
  await expect(stream).toBeVisible(pageRead);
  await stream
    .locator('[data-thing="meeting"]')
    .getByRole("button", { name: "Ask in chat" })
    .click();
  await expect(
    page.getByText(/^Prepare me for the Van Dijk renewal at /u).first()
  ).toBeVisible(pageRead);
});
