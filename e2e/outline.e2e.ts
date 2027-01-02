import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { test } from "./csp.ts";
import { peopleIn } from "./people.ts";

// The app's frame, empty, from the first paint (index.html's #outline,
// drawn by the build from Damsko's own parts: apps/web/src/outline/): its
// sidebar, with the head that is everyone's (Grasp's mark, the search and
// the fold), and its card stand exactly where the app's own stand once it
// has drawn them, open or folded as the person left the sidebar, and on a
// phone the card alone, looking as the app's do. So it hands over to the
// app with nothing moving, whatever Damsko's frame becomes. Then it is
// gone; a page drawn outside the frame never shows it.

/** The page's own code held back: what shows is index.html and its first stylesheet alone. */
const holdTheApp = async (page: Page): Promise<void> => {
  await page.route(
    /\/assets\/(?:index|locale-preload|boot-preload)-[\w-]+\.js$/u,
    () => {
      // Never answered.
    }
  );
};

/** Once the first stylesheet has come and applies. */
const firstPaintStyled = async (page: Page): Promise<void> => {
  await page.waitForFunction(() =>
    [...document.styleSheets].some(
      (sheet) =>
        sheet.href?.includes("/assets/first-paint-") === true &&
        sheet.cssRules.length > 0
    )
  );
};

/**
 * How the frame's sidebar and card stand in `scope`: their boxes, rounded
 * to the pixel, what they say of themselves, and how they look.
 */
const frameIn = async (page: Page, scope: "#outline" | "#root") =>
  await page.evaluate((within) => {
    const part = (selector: string) => {
      const element = document.querySelector<HTMLElement>(
        `${within} ${selector}`
      );
      if (element === null || element.getClientRects().length === 0) {
        return null;
      }
      const { x, y, width, height } = element.getBoundingClientRect();
      const style = getComputedStyle(element);
      const { variant, collapsible, side, state } = element.dataset;
      return {
        box: [x, y, width, height].map(Math.round),
        data: { variant, collapsible, side, state },
        backgroundColor: style.backgroundColor,
        borderRadius: style.borderRadius,
        color: style.color,
        line: getComputedStyle(element, "::after").boxShadow,
      };
    };
    const head = '[data-slot="app-shell-head"]';
    const row = document.querySelector<HTMLElement>(
      `${within} [data-slot="sidebar-wrapper"]`
    );
    return {
      // What the page beside the sidebar reads its fold from.
      rowState:
        window.innerWidth < 1024 ? undefined : row?.dataset.sidebarState,
      sidebar: part('aside[data-slot="sidebar"]'),
      mark: part(`${head} > span`),
      search: part(`${head} [data-slot="sidebar-menu-button"]`),
      fold: part(`${head} [data-slot="sidebar-trigger"]`),
      card: part('[data-slot="sidebar-inset"]'),
    };
  }, scope);

for (const { name, viewport, folded } of [
  { name: "open", viewport: { width: 1440, height: 900 }, folded: false },
  { name: "folded", viewport: { width: 1440, height: 900 }, folded: true },
  { name: "on a phone", viewport: { width: 390, height: 844 }, folded: false },
]) {
  test(`stands where the app's frame will, as it looks, ${name}`, async ({
    pageOf,
  }) => {
    const { member } = peopleIn("outline");
    const page = await pageOf(member, { viewport });
    if (folded) {
      await page.addInitScript(() => {
        localStorage.setItem("grasp.sidebar", "false");
      });
    }

    await holdTheApp(page);
    let outline: Awaited<ReturnType<typeof frameIn>>;
    try {
      await page.goto("/", { waitUntil: "commit" });
      await firstPaintStyled(page);
      const shown = page.locator("#outline");
      await expect(shown).toBeVisible();
      // Only a picture: out of a screen reader's reach and of the keyboard
      // and the pointer.
      await expect(shown).toHaveAttribute("aria-hidden", "true");
      await expect(shown).toHaveJSProperty("inert", true);
      outline = await frameIn(page, "#outline");
    } finally {
      await page.unrouteAll({ behavior: "ignoreErrors" });
    }

    await page.reload();
    await expect(page.locator("#root [data-slot=sidebar-inset]")).toBeVisible();
    await expect(page.locator("#outline")).toBeHidden();
    expect(outline).toStrictEqual(await frameIn(page, "#root"));
    expect(outline.card).not.toBeNull();
    if (viewport.width < 1024) {
      expect(outline.sidebar).toBeNull();
    } else {
      const state = folded ? "collapsed" : "expanded";
      expect(outline.sidebar?.data.state).toBe(state);
      expect(outline.rowState).toBe(state);
    }
    if (name === "open") {
      expect(outline.mark).not.toBeNull();
    }
  });
}

test("never shows on a page drawn outside the frame", async ({ page }) => {
  await holdTheApp(page);
  try {
    await page.goto("/sign-in", { waitUntil: "commit" });
    await firstPaintStyled(page);
    await expect(page.locator("#outline")).toBeHidden();
  } finally {
    await page.unrouteAll({ behavior: "ignoreErrors" });
  }
});
