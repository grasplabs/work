import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

/**
 * Drops a staff list on the setup's "Who works here?". Where the company
 * has a list already, from this test or one before it, the step shows who
 * is in, and a press on "Add another list" opens the ways in again.
 */
export const giveStaffList = async (
  page: Page,
  list: { name: string; mimeType: string; buffer: Buffer }
): Promise<void> => {
  const another = page.getByRole("button", { name: "Add another list" });
  const field = page.locator('input[type="file"]');
  await expect(another.or(field)).toHaveCount(1);
  if ((await another.count()) === 1) {
    await another.click();
  }
  await field.setInputFiles(list);
};
