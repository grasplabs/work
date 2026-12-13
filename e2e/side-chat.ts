import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

/** A fresh workspace keeps the side chat closed until its builder opens it. */
export const openSideChat = async (page: Page): Promise<Locator> => {
  await page
    .getByRole("button", { name: "Show or hide the chat", expanded: false })
    .click();
  const chat = page.getByRole("region", { name: "Chat", exact: true });
  await expect(chat).toBeVisible();
  return chat;
};
