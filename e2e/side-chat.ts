import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

/** A fresh workspace keeps the side chat closed until its builder opens it. */
export const openSideChat = async (page: Page): Promise<Locator> => {
  await page
    .getByRole("button", { name: "Show or hide the chat", expanded: false })
    .click();
  const chat = page.getByRole("region", { name: "Chat", exact: true });
  await expect(chat).toBeVisible();
  // The chat is visible while it is still taking its width. The page's
  // toolbar can swap a button for its icon until the panels settle.
  await expect(
    page.locator('[data-panels="open"]').filter({ has: chat })
  ).toBeVisible();
  return chat;
};
