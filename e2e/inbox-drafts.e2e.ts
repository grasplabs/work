import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { test } from "./csp.ts";
import { peopleIn, signInStaff } from "./people.ts";
import type { Person } from "./people.ts";
import { expectNoError } from "./said.ts";

// Home (/inbox): Grasp's staff see the sample day, everyone else what
// really waits on them. On the day, its cards worked in place: a drafted
// reply changed, sent and taken back; all the replies sent one after
// another, the one Gmail refuses tried again; the meeting moved to a time
// that runs into others' and moved back; the deal's onboarding moved on
// and back; a card finished, undone, finished and reopened, the list shown
// whole and a row bringing its card into view, a rating, and Ask in chat.
// Home in the sidebar opens it, and the sidebar folds and shows again from
// the keyboard. The day keeps one state for the session, so each test
// works in a session of its own.

/** How long the day may take to show. */
const pageRead = { timeout: 20_000 };

/** Grasp's staff, on the sample day. */
const day = async (pageOf: (person: Person) => Promise<Page>) => {
  const page = await pageOf(await signInStaff());
  await page.goto("/inbox");
  await expect(page.getByRole("list", { name: "Today's cards" })).toBeVisible(
    pageRead
  );
  return page;
};

test("someone not of Grasp's staff sees what waits on them at Home, and no sample day", async ({
  pageOf,
}) => {
  const { admin } = peopleIn("inbox");
  const page = await pageOf(admin);
  await page.goto("/inbox");
  await expect(
    page
      .getByRole("list", { name: "What waits on you" })
      .or(page.getByText("Nothing waits for you"))
  ).toBeVisible(pageRead);
  await expect(page.getByRole("list", { name: "Today's cards" })).toHaveCount(
    0
  );
  await expect(page.getByText("5 replies drafted")).toHaveCount(0);
  await expect(
    page.getByRole("heading", { name: /^Good (?:morning|afternoon|evening)/u })
  ).toHaveCount(0);
  await expectNoError(page);
});

test("a drafted reply changes in place, sends from its card, and comes back with Undo as it was changed", async ({
  pageOf,
}) => {
  const page = await day(pageOf);
  const card = page.locator('[data-thing="drafts"]');
  const row = card
    .getByRole("listitem")
    .filter({ hasText: "Copy of invoice 2024-118" })
    .first();

  await card.getByRole("button", { name: "Copy of invoice 2024-118" }).click();
  const reply = card.getByRole("region", {
    name: "Reply: Re: Copy of invoice 2024-118",
  });
  await expect(reply).toBeVisible();
  await expect(reply.getByText("invoice-2024-118.pdf")).toBeVisible();

  // Its words change in place, and someone joins it.
  const message = reply.getByRole("textbox", { name: "Message" });
  await message.fill("Hi Marieke,\n\nHere it is again, attached.\n\nSanne");
  const add = reply.getByRole("textbox", { name: "Add someone" }).first();
  await add.fill("femke@noordkade.example");
  await add.press("Enter");
  await expect(reply.getByText("Femke", { exact: true })).toBeVisible();

  // Sent from the card's footer (its last Send: the rows have their own),
  // the reply folds and its row says so, with Undo.
  await card.getByRole("button", { name: "Send", exact: true }).last().click();
  await expect(reply).toHaveCount(0);
  await expect(
    row.getByRole("button", { name: /^Sent Copy of invoice 2024-118/u })
  ).toBeVisible();

  // Taken back and opened again, it is the reply as changed.
  await row.getByRole("button", { name: "Undo" }).click();
  await card.getByRole("button", { name: "Copy of invoice 2024-118" }).click();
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
  const page = await day(pageOf);
  const card = page.locator('[data-thing="drafts"]');

  await card.getByRole("button", { name: "Send all 5" }).click();
  await expect(card.getByText("Sending 1 of 5").first()).toBeVisible();
  await expect(card.getByText("Sending 5 of 5").first()).toBeVisible();
  await expect(card.getByText(/^Sending \d of 5$/u)).toHaveCount(0, pageRead);

  // Every one went but Daan's, each with its Undo; Daan's shows even
  // under "+2 more", and says why it wasn't sent.
  await expect(card.getByRole("button", { name: "Undo" })).toHaveCount(4);
  const daan = card
    .getByRole("listitem")
    .filter({ hasText: "Access to the dashboard" })
    .first();
  await expect(
    daan.getByRole("button", { name: /^Not sent Access to the dashboard/u })
  ).toBeVisible();
  await expect(daan.getByRole("alert")).toHaveText(
    "Gmail didn't take it: the address bounced. Check it, then try again."
  );
  await expect(daan.getByRole("button", { name: "Edit" })).toBeVisible();

  // The footer sends what is left, not all; then nothing is left to send.
  await card.getByRole("button", { name: "Send 1 remaining" }).click();
  await expect(
    daan.getByRole("button", { name: /^Sent Access to the dashboard/u })
  ).toBeVisible(pageRead);
  await expect(daan.getByRole("alert")).toHaveCount(0);
  await expect(card.getByRole("button", { name: "Undo" })).toHaveCount(5);
  await expect(
    card.getByRole("button", { name: /^Send \d+ remaining$/u })
  ).toHaveCount(0);
  await expectNoError(page);
});

test("the meeting moves to a time that runs into others', saves, and moves back with Undo", async ({
  pageOf,
}) => {
  const page = await day(pageOf);
  const card = page.locator('[data-thing="meeting"]');

  await card.getByRole("button", { name: "Move" }).click();
  const change = card.getByRole("region", {
    name: "Event change: Van Dijk renewal",
  });
  await expect(change).toBeVisible();
  // Unchanged, there is nothing to save yet.
  const save = card.getByRole("button", { name: "Save changes" });
  await expect(save).toHaveAttribute("aria-disabled", "true");
  await expect(save).toHaveAccessibleDescription(
    "Change the time or the guests first"
  );

  await change.getByRole("button", { name: /11:00.* → 11:30/u }).click();
  await page.getByRole("combobox", { name: "Starts" }).click();
  await page.getByRole("option", { name: "12:30" }).click();
  await page.keyboard.press("Escape");
  await expect(change.getByText("Conflicts")).toBeVisible();

  await save.click();
  await expect(
    card.getByRole("link", { name: /^12:30.* · 30 min$/u })
  ).toBeVisible();
  // The card's title says the new time too.
  await expect(
    card.getByRole("link", { name: /^Van Dijk renewal at 12:30/u })
  ).toBeVisible();

  await card.getByRole("button", { name: "Undo" }).click();
  await expect(
    card.getByRole("link", { name: /^11:00.* · 30 min$/u })
  ).toBeVisible();
  await expectNoError(page);
});

test("the deal's onboarding moves to another step, saved to Attio, and back with Undo", async ({
  pageOf,
}) => {
  const page = await day(pageOf);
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
  const page = await day(pageOf);
  const stream = page.getByRole("list", { name: "Today's cards" });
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
  const page = await day(pageOf);
  const stream = page.getByRole("list", { name: "Today's cards" });
  await stream
    .locator('[data-thing="meeting"]')
    .getByRole("button", { name: "Ask in chat" })
    .click();
  await expect(
    page.getByText(/^Prepare me for the Van Dijk renewal at /u).first()
  ).toBeVisible(pageRead);
});

test("Home in the sidebar opens the day, and the sidebar folds and comes back from the keyboard", async ({
  pageOf,
}) => {
  const page = await pageOf(await signInStaff());
  await page.goto("/");
  const home = page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: /^Home/u });
  await home.click();
  await expect(page).toHaveURL(/\/inbox$/u);
  await expect(page.getByRole("list", { name: "Today's cards" })).toBeVisible(
    pageRead
  );
  await expect(home).toHaveAttribute("aria-current", "page");

  // Folded, the sidebar is out of reach and focus moves to the fold
  // button in the page's bar; shown again, back to the sidebar's own.
  const sidebar = page.locator('[data-slot="sidebar-container"]');
  const focused = page.locator(":focus");
  await sidebar
    .getByRole("button", { name: "Show or hide the sidebar" })
    .focus();
  await page.keyboard.press("Enter");
  await expect(sidebar).toHaveJSProperty("inert", true);
  await expect(focused).toHaveAccessibleName("Show or hide the sidebar");
  await expect(sidebar.locator(":focus")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await expect(sidebar).toHaveJSProperty("inert", false);
  await expect(
    sidebar.getByRole("button", { name: "Show or hide the sidebar" })
  ).toBeFocused();

  // Folded on a page with no bar of its own (the chat's start), the page
  // still offers the button that brings the sidebar back.
  await page.keyboard.press("Enter");
  await expect(sidebar).toHaveJSProperty("inert", true);
  await page.goto("/");
  const open = page
    .getByRole("main")
    .getByRole("button", { name: "Show or hide the sidebar" });
  await open.click();
  await expect(sidebar).toHaveJSProperty("inert", false);
  await expectNoError(page);
});
