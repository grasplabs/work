import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { test } from "./csp.ts";
import { peopleIn } from "./people.ts";

// The frame's sidebar, end to end, as Grasp composes it: it folds away
// under the page and opens again by its own trigger, the page bar's and
// its keys; folded away it is out of reach, also while the page still
// glides over it; focus goes to the trigger that is left each way; and
// with reduced motion it folds at once. How the sidebar folds is Damsko's
// (its sidebar spec); here it is the frame the app draws round every page.

const TOGGLE = "Show or hide the sidebar";

/**
 * The app's sidebar in every state. Folded away it is inert, out of a
 * screen reader's reach, so its role finds it only while it is open. In
 * the app's root: index.html's empty frame (#outline) holds one too.
 */
const sidebarOf = (page: Page) => page.locator('#root [data-slot="sidebar"]');

/** The sidebar's landmark, as a screen reader finds it: only while open. */
const landmarkOf = (page: Page) =>
  page.getByRole("complementary", { name: "Sidebar" });

/** The keys as the trigger names them ("Meta+B" on a Mac, "Control+B" elsewhere), pressed. */
const pressKeys = async (page: Page, trigger: Locator) => {
  const keys = await trigger.getAttribute("aria-keyshortcuts");
  expect(keys).toMatch(/\+B$/u);
  await page.keyboard.press(keys?.replace(/B$/u, "b") ?? "");
};

/**
 * Presses with `press` and holds every motion of the sidebar `ms` in, from
 * the first frame of the transition the press starts: the hold is set in
 * the page before the press, so no round trip to the page can come after
 * the motion has run, on a loaded machine too. Waits until `settled` (the
 * state the press leads to) is drawn and the hold has been taken, and
 * returns how many motions it held. A hold the press never took is taken
 * down again.
 */
const pressHeldAt = async (
  sidebar: Locator,
  ms: number,
  press: () => Promise<void>,
  settled: () => Promise<void>
): Promise<number> => {
  await sidebar.evaluate((node, at) => {
    const hold = () => {
      const running = node.getAnimations({ subtree: true });
      for (const animation of running) {
        animation.pause();
        animation.currentTime = at;
      }
      Reflect.set(node, "heldMotions", running.length);
    };
    node.addEventListener("transitionrun", hold, { once: true });
    node.addEventListener(
      "drophold",
      () => {
        node.removeEventListener("transitionrun", hold);
      },
      { once: true }
    );
  }, ms);
  const heldNow = async () =>
    await sidebar.evaluate((node) =>
      Number(Reflect.get(node, "heldMotions") ?? 0)
    );
  try {
    await press();
    await settled();
    await expect.poll(heldNow).toBeGreaterThan(0);
    return await heldNow();
  } finally {
    await sidebar.evaluate((node) => {
      node.dispatchEvent(new Event("drophold"));
      Reflect.deleteProperty(node, "heldMotions");
    });
  }
};

const finishMotion = async (sidebar: Locator) => {
  await sidebar.evaluate((node) => {
    for (const animation of node.getAnimations({ subtree: true })) {
      animation.finish();
    }
  });
};

/** Where focus is: in the sidebar, elsewhere on the page, or lost. */
const focusIs = async (page: Page) =>
  await page.evaluate(() => {
    const active = document.activeElement;
    if (active === null || active === document.body) {
      return "lost";
    }
    return active.closest("aside") === null ? "page" : "sidebar";
  });

test("a person folds the sidebar away and opens it by its triggers and its keys, focus on the trigger that is left", async ({
  pageOf,
}) => {
  const { member } = peopleIn("frameSidebar");
  const page = await pageOf(member);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  const sidebar = sidebarOf(page);
  // Its own trigger, read only while it is open.
  const own = landmarkOf(page).getByRole("button", { name: TOGGLE });
  const bar = page.getByRole("main").getByRole("button", { name: TOGGLE });
  await expect(own).toHaveAttribute("aria-expanded", "true");
  await expect(sidebar).toHaveAttribute("data-state", "expanded");

  // Its own trigger folds it; focus goes to the page bar's, now shown.
  await own.focus();
  await page.keyboard.press("Enter");
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
  await expect(bar).toHaveAttribute("aria-expanded", "false");
  await expect(bar).toBeFocused();
  // Folded away it is out of reach: no tab stop, nothing a screen reader finds.
  await expect(sidebar).toHaveJSProperty("inert", true);

  // The page bar's opens it, and goes; focus goes back to the sidebar's own.
  await page.keyboard.press("Enter");
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  await expect(own).toHaveAttribute("aria-expanded", "true");
  await expect(own).toBeFocused();
  await expect(sidebar).toHaveJSProperty("inert", false);

  // The keys do the same, from either trigger.
  await pressKeys(page, own);
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
  await expect(bar).toBeFocused();
  await pressKeys(page, bar);
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  await expect(own).toBeFocused();
});

test("folding away, the sidebar is out of reach from the press: Tab while the page glides over it goes on in the page, and focus is never lost", async ({
  pageOf,
}) => {
  const { member } = peopleIn("frameSidebar");
  const page = await pageOf(member);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await page.goto("/");
  const sidebar = sidebarOf(page);
  const open = landmarkOf(page);
  const own = open.getByRole("button", { name: TOGGLE });
  await open
    .getByRole("navigation", { name: "Main" })
    .getByRole("link")
    .first()
    .focus();
  // Still in sight as the page glides over it, 40 ms in, and Tab pressed then.
  const held = await pressHeldAt(
    sidebar,
    40,
    async () => {
      await pressKeys(page, own);
    },
    async () => {
      await expect(sidebar).toHaveAttribute("data-state", "collapsed");
    }
  );
  expect(held).toBeGreaterThan(0);
  await page.keyboard.press("Tab");
  expect(await focusIs(page)).toBe("page");
  await finishMotion(sidebar);
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
  expect(await focusIs(page)).toBe("page");
});

test("with reduced motion the sidebar folds and opens at once", async ({
  pageOf,
}) => {
  const { member } = peopleIn("frameSidebar");
  const page = await pageOf(member);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto("/");
  const sidebar = sidebarOf(page);
  const own = landmarkOf(page).getByRole("button", { name: TOGGLE });
  // The fold's own time, and what of the sidebar moves: its transitions,
  // a colour easing aside.
  const fold = async () =>
    await sidebar.evaluate((node) => ({
      duration: getComputedStyle(node).transitionDuration,
      moving: node
        .getAnimations({ subtree: true })
        .filter((motion) => motion instanceof CSSTransition)
        .map((motion) => motion.transitionProperty)
        .filter((name) => !name.includes("color")),
    }));
  expect(await fold()).toStrictEqual({ duration: "0s", moving: [] });
  await own.click();
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
  expect(await fold()).toStrictEqual({ duration: "0s", moving: [] });
  await page.getByRole("main").getByRole("button", { name: TOGGLE }).click();
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  expect(await fold()).toStrictEqual({ duration: "0s", moving: [] });
});

/** How a row stands: its weight, how long its colours take to change now, and its end room. */
const rowLook = async (row: Locator) =>
  await row.evaluate((node) => {
    const style = getComputedStyle(node);
    return {
      weight: style.fontWeight,
      fade: style.transitionDuration.split(",")[0]?.trim(),
      end: style.paddingInlineEnd,
    };
  });

test("the page you are on stands out by its weight, and a row lights the moment the pointer is on it and lets go quickly as it leaves, nothing moving", async ({
  pageOf,
}) => {
  const { member } = peopleIn("frameSidebar");
  const page = await pageOf(member);
  await page.goto("/brain");
  const nav = page.getByRole("navigation", { name: "Main" });
  const brain = nav.getByRole("link", { name: "Brain", exact: true });
  const apps = nav.getByRole("link", { name: "Apps", exact: true });
  const home = nav.getByRole("link", { name: "Home", exact: true });
  await expect(brain).toHaveAttribute("aria-current", "page");
  const atRest = await rowLook(apps);
  expect(atRest).toMatchObject({ weight: "400", fade: "0.07s" });
  expect(await rowLook(brain)).toMatchObject({ weight: "500" });

  await home.hover();
  await apps.hover();
  // The row under the pointer lights in the same frame; the one it left fades.
  expect(await rowLook(apps)).toStrictEqual({ ...atRest, fade: "0s" });
  expect(await rowLook(home)).toMatchObject({ fade: "0.07s" });

  await page.emulateMedia({ reducedMotion: "reduce" });
  await home.hover();
  expect(await rowLook(apps)).toMatchObject({ fade: "0s" });
});
