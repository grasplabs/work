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
 * Picks the item whose row, and card, are named by its own sentence
 * (`card`): a row says nothing but that.
 */
export const toItem = async (page: Page, card: RegExp): Promise<Locator> => {
  await showAll(page);
  // Exclude the list item that wraps the folded rows under Show all.
  const link = inboxList(page)
    .getByRole("listitem")
    .filter({ hasNot: page.getByRole("list") })
    .getByRole("link", { name: card });
  await link.click({ timeout: 20_000 });
  const href = await link.getAttribute("href");
  if (href === null) {
    throw new Error("Missing Home card address");
  }
  await expect(page).toHaveURL(href);
  const opened = page.getByRole("article", { name: card });
  await expect(opened).toBeVisible();
  return opened;
};

/**
 * Waits as a calm person does before the next press: until nothing on Home
 * moves any more, and past the moment after that in which it takes no
 * press (apps/web/src/home/home-press-guard.ts), which `page.clock`, installed
 * by the test, skips.
 */
export const calm = async (page: Page): Promise<void> => {
  let before = "";
  await expect
    .poll(
      async () => {
        const now = await page.evaluate(() => {
          const moving = document
            .getAnimations()
            .filter(
              ({ effect, playState }) =>
                playState === "running" &&
                effect?.getComputedTiming().iterations !== Infinity
            ).length;
          const tops = [...document.querySelectorAll("main article, main li")]
            .map((each) => each.getBoundingClientRect().top)
            .join(" ");
          return `${moving} moving, ${tops}`;
        });
        const still = now === before && now.startsWith("0 ");
        before = now;
        return still;
      },
      { intervals: [100] }
    )
    .toBe(true);
  await page.clock.fastForward(1000);
};

/** What Home said was done with an item, for a screen reader. */
export const saidOf = (page: Page): Locator => page.getByRole("status");
