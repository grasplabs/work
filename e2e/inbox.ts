import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

// Home (/inbox) lists what waits on the person, and other tests' items may
// wait in it too: a test picks the one it is about from its row, as a
// person would, and answers it on its card (apps/web/src/home/). Past its
// first rows the list folds the rest under Show all.

/** Home's list of what waits. */
export const inboxList = (page: Page): Locator =>
  page.getByRole("list", { name: "What waits on you" });

/** Unfolds the rest of Home's list, where it folds any under Show all. */
export const showAll = async (page: Page): Promise<void> => {
  await expect(inboxList(page)).toBeVisible({ timeout: 20_000 });
  const more = page.getByRole("button", { name: "Show all" });
  if (await more.isVisible()) {
    await more.click();
  }
};

/**
 * Picks the item whose row says `row`, and gives its card, named by its
 * own sentence (`card`).
 */
export const toItem = async (
  page: Page,
  row: RegExp,
  card: RegExp
): Promise<Locator> => {
  await showAll(page);
  await inboxList(page)
    .getByRole("link")
    .filter({ has: page.getByText(row) })
    .first()
    .click({ timeout: 20_000 });
  const opened = page.getByRole("region", { name: card });
  await expect(opened).toBeVisible();
  return opened;
};

/** What Home said was done with an item, for a screen reader. */
export const saidOf = (page: Page): Locator => page.getByRole("status");
