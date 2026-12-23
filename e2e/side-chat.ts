import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

/** Resize from the middle of the seam. A second distance pulls back before letting go. */
const pull = async (handle: Locator, distance: number, back?: number) => {
  const { mouse } = handle.page();
  await handle.hover();
  const bounds = await handle.boundingBox();
  if (!bounds) {
    throw new Error("Missing chat resize handle");
  }
  const x = bounds.x + bounds.width / 2;
  const y = bounds.y + bounds.height / 2;
  await mouse.down();
  await mouse.move(x + distance, y, { steps: 4 });
  if (back !== undefined) {
    await mouse.move(x + back, y);
  }
};

/** The dock's two rows, both edges of the handle, and the same draft across layout changes. */
export const resizeSideChat = async (chat: Locator, draft: string) => {
  const page = chat.page();
  const handle = page.getByRole("separator", { name: "Resize the chat" });
  const box = chat.getByRole("textbox");
  const send = chat.locator('[data-slot="prompt-input-submit"]');
  const separateRows = async () => {
    const field = await box.boundingBox();
    const control = await send.boundingBox();
    if (!field || !control) {
      throw new Error("Missing composer controls");
    }
    return field.y + field.height <= control.y;
  };
  const position = async () => {
    const bounds = await handle.boundingBox();
    return bounds?.x;
  };
  await expect(handle).toBeVisible();
  const initial = await position();
  await handle.press("End");
  await expect.poll(separateRows).toBe(true);
  const minimum = await position();
  await pull(handle, 48, 20);
  await page.mouse.up();
  await expect(handle).toBeVisible();
  expect(await position()).toBe(minimum);

  await handle.press("ArrowLeft");
  const saved = await position();
  await pull(handle, 80);
  await page.keyboard.press("Escape");
  await page.mouse.up();
  await expect.poll(position).toBe(saved);
  // Past an edge it goes while the button is still down, and letting go adds nothing.
  // Going full screen resets the docked width to its normal starting width.
  await pull(handle, -480);
  await expect.poll(separateRows).toBe(false);
  await page.mouse.up();
  await expect(chat).toBeVisible();
  await expect(box).toHaveText(draft);
  await chat.getByRole("button", { name: "Leave full screen" }).click();
  await expect(handle).toBeVisible();
  await expect.poll(position).toBe(initial);
  await pull(handle, 160);
  await expect(chat).toBeHidden();
  await page.mouse.up();
  await expect(chat).toBeHidden();
  await page.keyboard.press("ControlOrMeta+j");
  await expect(handle).toBeVisible();
  await expect.poll(position).toBe(initial);
  await expect(box).toHaveText(draft);
};

/** Wait for the dock to take its width before using a responsive toolbar. */
export const dockedChat = async (page: Page): Promise<Locator> => {
  const chat = page.getByRole("region", { name: "Chat", exact: true });
  await expect(chat).toBeVisible();
  // The chat is visible while it is still taking its width. The page's
  // toolbar can swap a button for its icon until the panels settle.
  await expect(
    page.locator('[data-panels="open"]').filter({ has: chat })
  ).toBeVisible();
  return chat;
};

/** A fresh workspace keeps the side chat closed until its builder opens it. */
export const openSideChat = async (page: Page): Promise<Locator> => {
  await page
    .getByRole("button", { name: "Show or hide the chat", expanded: false })
    .click();
  return await dockedChat(page);
};
