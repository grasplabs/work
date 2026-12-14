import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

// Home (/inbox) shows a card for each thing that waits on the person, and
// other tests' items may wait there too: a test picks the one it is about
// by its card's own sentence, as a person would, and answers it there
// (apps/web/src/home/).

/** Home's cards of what waits. */
export const inboxCards = (page: Page): Locator =>
  page.getByRole("list", { name: "Cards" });

/** The card named by its own sentence (`card`), brought into view. */
export const toItem = async (page: Page, card: RegExp): Promise<Locator> => {
  const opened = inboxCards(page).getByRole("region", { name: card });
  await opened.scrollIntoViewIfNeeded({ timeout: 20_000 });
  await expect(opened).toBeVisible();
  return opened;
};

/** What Home said was done with an item, for a screen reader. */
export const saidOf = (page: Page): Locator => page.getByRole("status");
