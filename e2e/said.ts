import type { Locator, Page } from "@playwright/test";

// What a page says to the person in its toasts. Damsko's
// Toaster and the old kit's both draw each toast as one card marked
// `data-slot="toast"` with its type in `data-type`. A toast's words are
// found on that card: Damsko's region also repeats them, a moment later,
// in a hidden live region for a screen reader, where they stay, so the
// words alone match twice.

/** The toast card that shows `text`, Damsko's or the old kit's. */
export const toastSaying = (page: Page, text: string | RegExp): Locator =>
  page.locator('[data-slot="toast"]').filter({ hasText: text });
