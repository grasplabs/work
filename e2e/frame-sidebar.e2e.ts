import { randomUUID } from "node:crypto";

import { expect } from "@playwright/test";
import type { Locator, Page } from "@playwright/test";

import { test } from "./csp.ts";
import { apiOf, peopleIn } from "./people.ts";
import { chatFrom } from "./seeded-chats.ts";

// The frame's sidebar, end to end, as Grasp composes it: it folds away
// under the page and opens again by its own trigger, the page's and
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

test("an address no page or App has shows the missing page in the frame", async ({
  pageOf,
}) => {
  const { member } = peopleIn("frameSidebar");
  const page = await pageOf(member);
  await page.goto("/no-such-page");
  await expect(
    page.getByRole("heading", { name: "This page is not here" })
  ).toBeVisible();
  await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
});

for (const width of [390, 1440]) {
  test(`the sidebar opens from the first Tab stop on Apps at ${width}px`, async ({
    pageOf,
  }) => {
    const { member } = peopleIn("frameSidebar");
    const page = await pageOf(member, { viewport: { width, height: 844 } });
    await page.addInitScript(() => {
      localStorage.setItem("grasp.sidebar", "false");
    });
    await page.goto("/apps");
    const main = page.getByRole("main");
    await expect(main.getByRole("heading", { level: 1 })).toBeVisible();
    await page.keyboard.press("Tab");
    await expect(main.getByRole("button", { name: TOGGLE })).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(page.getByRole("navigation", { name: "Main" })).toBeVisible();
    // The closed chat adds no height: a swipe never moves the bar away.
    await expect(page.locator('[data-slot="app-shell-panels"]')).toBeAttached();
    expect(
      await page.evaluate(
        () => document.documentElement.scrollHeight - window.innerHeight
      )
    ).toBe(0);
  });
}

test("no style asks what holds the whole page what is in it", async ({
  pageOf,
}) => {
  const { member } = peopleIn("frameSidebar");
  const page = await pageOf(member);
  await page.goto("/");
  await expect(page.getByRole("main")).toBeVisible();
  // `.card:has(…) *`, StyleX's `when.ancestor(":has(…)", marker)`: with the
  // marker round the page, the browser works out every style in it again on
  // each popup, tooltip and streamed word.
  const asked = await page.evaluate(() => {
    const css = [...document.styleSheets]
      .flatMap((sheet) => [...sheet.cssRules])
      .map((rule) => rule.cssText)
      .join("\n");
    const markers = [
      ...css.matchAll(/:where\(\.(?<marker>[\w-]+)[^\s),]*:has\(/gu),
    ].map(({ groups }) => groups?.marker ?? "");
    return {
      found: markers.length > 0,
      roundThePage: markers.filter(
        (marker) => document.querySelector(`.${marker} main`) !== null
      ),
    };
  });
  expect(asked).toStrictEqual({ found: true, roundThePage: [] });
});

test("over a Soul's dark page the frame's buttons are white, and in the page's own ink while it is scrolled away", async ({
  pageOf,
}) => {
  const { member } = peopleIn("frameSidebar");
  const { core, api } = apiOf(member);
  let soul: string;
  try {
    const { teammateId } = await api.teammates.create({
      name: "Bea",
      role: "Answer Writer",
      starter: "answers",
      hue: "leaf",
      shape: "cloud",
      variant: null,
      outsideMail: "review",
      playbook: "Ask for what is missing.",
      key: randomUUID(),
    });
    soul = teammateId;
  } finally {
    core[Symbol.dispose]();
  }
  // Light, where the page's own ink is not white too; on a phone, where
  // both buttons lie over the page.
  const page = await pageOf(member, {
    colorScheme: "light",
    viewport: { width: 390, height: 500 },
  });
  const main = page.getByRole("main");
  const menu = main.getByRole("button", { name: TOGGLE });
  const chat = main.locator('[data-slot="chat-toggle"]');
  const white = "rgb(255, 255, 255)";
  await page.goto(`/teammates?item=${soul}`);
  const name = main.getByRole("heading", { level: 1, name: "Bea" });
  await expect(name).toBeVisible();
  await expect(menu).toHaveCSS("color", white);
  await expect(chat).toHaveCSS("color", white);

  await name.hover();
  await page.mouse.wheel(0, 3000);
  await expect(menu).not.toHaveCSS("color", white);
  await expect(chat).not.toHaveCSS("color", white);

  await page.mouse.wheel(0, -3000);
  await expect(menu).toHaveCSS("color", white);
  await expect(chat).toHaveCSS("color", white);
});

/** The middle of what is drawn, and how wide it is. */
const middleOf = async (at: Locator) =>
  await at.evaluate((el) => {
    const { left, top, width, height } = el.getBoundingClientRect();
    return { x: left + width / 2, y: top + height / 2, width };
  });

test("on a phone the menu button stands level with a chat's title, and at the same spot on Chat's start", async ({
  pageOf,
}) => {
  const { member } = peopleIn("frameSidebar");
  const page = await pageOf(member, {
    viewport: { width: 390, height: 844 },
    isMobile: true,
    hasTouch: true,
  });
  const { core, api } = apiOf(member);
  let id: string;
  try {
    id = await chatFrom(
      api,
      "Plan the week",
      [{ question: "What is on this week?", answer: "Two meetings." }],
      Date.now() - 3_600_000
    );
  } finally {
    core[Symbol.dispose]();
  }
  const menu = page.getByRole("main").getByRole("button", { name: TOGGLE });
  await page.goto(`/chats/${id}`);
  const title = page.getByRole("button", {
    name: "Plan the week",
    exact: true,
  });
  await expect(title).toBeVisible();
  const onChat = await middleOf(menu);
  const level = await middleOf(title);
  // A finger's button, larger than the place it stands in.
  expect(onChat.width).toBe(44);
  expect(Math.abs(onChat.y - level.y)).toBeLessThan(1);

  await page.goto("/");
  await expect(menu).toBeVisible();
  expect(await middleOf(menu)).toStrictEqual(onChat);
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
  const corner = page.getByRole("main").getByRole("button", { name: TOGGLE });
  await expect(own).toHaveAttribute("aria-expanded", "true");
  await expect(sidebar).toHaveAttribute("data-state", "expanded");

  // Its own trigger folds it; focus goes to the page's, now shown.
  await own.focus();
  await page.keyboard.press("Enter");
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
  await expect(corner).toHaveAttribute("aria-expanded", "false");
  await expect(corner).toBeFocused();
  // Folded away it is out of reach: no tab stop, nothing a screen reader finds.
  await expect(sidebar).toHaveJSProperty("inert", true);

  // The page's opens it, and goes; focus goes back to the sidebar's own.
  await page.keyboard.press("Enter");
  await expect(sidebar).toHaveAttribute("data-state", "expanded");
  await expect(own).toHaveAttribute("aria-expanded", "true");
  await expect(own).toBeFocused();
  await expect(sidebar).toHaveJSProperty("inert", false);

  // Home uses the frame's floating trigger instead of Chat's own.
  await landmarkOf(page)
    .getByRole("link", { name: /^Home\b/u })
    .click();
  await expect(page).toHaveURL(/\/inbox$/u);
  await expect(
    page.getByRole("main").getByRole("heading", { level: 1 })
  ).toBeVisible();
  await own.focus();
  // The keys do the same, from either trigger.
  await pressKeys(page, own);
  await expect(sidebar).toHaveAttribute("data-state", "collapsed");
  await expect(corner).toBeFocused();
  await pressKeys(page, corner);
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

  // A transition can start after this frame, as the pointer or focus changes
  // on reopening. Check the time it would take even between transitions.
  const transitions = await sidebar.evaluate((node) =>
    [...node.querySelectorAll("*")]
      .filter((element) =>
        getComputedStyle(element)
          .transitionDuration.split(",")
          .some((time) => time.trim() !== "0s")
      )
      .map((element) => getComputedStyle(element).transitionProperty)
  );
  expect(transitions).toStrictEqual([]);
});

/**
 * Where a row's title starts through what is moving in the row now, stepped through by hand from
 * start to end, and how long the row's actions take to come in.
 */
const titleStarts = async (row: Locator) =>
  await row.evaluate((item) => {
    const name = item.querySelector("[data-row-name]");
    const moving = item
      .getAnimations({ subtree: true })
      .filter((animation) => animation instanceof CSSTransition);
    const starts = [0, 0.25, 0.5, 0.75, 1].map((along) => {
      for (const animation of moving) {
        const end = animation.effect?.getComputedTiming().endTime;
        animation.pause();
        animation.currentTime = typeof end === "number" ? end * along : 0;
      }
      return name?.getBoundingClientRect().left ?? Number.NaN;
    });
    for (const animation of moving) {
      animation.finish();
    }
    const times = [
      ...item.querySelectorAll("[data-slot=sidebar-menu-action]"),
    ].map((action) => getComputedStyle(action).transitionDuration);
    return { starts, times };
  });

test("a chat's row makes room for its pin and ⋯ as the pointer comes, its long title panning to its end beside them and back, and its pin pins it in one press", async ({
  pageOf,
}) => {
  const { member } = peopleIn("frameSidebar");
  const title = "A plan whose title runs on well past the sidebar's end";
  const { api, core } = apiOf(member);
  try {
    await chatFrom(
      api,
      title,
      [{ question: "Where do we start?", answer: "With the plan." }],
      Date.now() - 60_000
    );
  } finally {
    core[Symbol.dispose]();
  }
  const page = await pageOf(member);
  await page.goto("/");
  const chats = page
    .getByRole("navigation", { name: "Main" })
    .getByRole("list", { name: "Chats" });
  const row = chats
    .getByRole("listitem")
    .filter({ has: page.locator("[data-row-name]", { hasText: title }) });
  const link = row.locator("[data-slot=sidebar-menu-button]");
  const pin = row.getByRole("button", { name: "Pin chat" });
  await expect(pin).toHaveCSS("opacity", "0");

  const still = await titleStarts(row);
  const [atRest] = still.starts;
  await link.hover();
  const coming = await titleStarts(row);
  // The title's box keeps its start as the pin and ⋯ come in: only its end gives way.
  expect(new Set(coming.starts)).toStrictEqual(new Set([atRest]));
  await expect(pin).toHaveCSS("opacity", "1");
  await expect(
    row.getByRole("button", { name: `More for ${title}` })
  ).toHaveCSS("opacity", "1");
  // A title too long for what is left beside them pans inside its box to its end, which stands
  // in view before the pin, never under it; the pointer gone, it is back at its start.
  const name = row.locator("[data-row-name]");
  /** How far its words stand along from their start. */
  const along = async () =>
    await name.evaluate((words) => Math.abs(words.scrollLeft));
  /** How far its words have still to go to their end. */
  const toGo = async () =>
    await name.evaluate(
      (words) =>
        words.scrollWidth - words.clientWidth - Math.abs(words.scrollLeft)
    );
  const cut = await toGo();
  expect(cut).toBeGreaterThan(0);
  await expect.poll(toGo, { timeout: 15_000 }).toBeLessThanOrEqual(0.5);
  const nameBox = await name.boundingBox();
  const pinBox = await pin.boundingBox();
  expect((nameBox?.x ?? 0) + (nameBox?.width ?? 0)).toBeLessThanOrEqual(
    pinBox?.x ?? 0
  );
  await page.mouse.move(0, 0);
  await expect.poll(along).toBeLessThanOrEqual(0.5);
  const back = await titleStarts(row);
  expect(back.starts).toContain(atRest);

  // Its pin pins it, and pressed again unpins it, the menu left shut.
  const more = row.getByRole("button", { name: `More for ${title}` });
  const unpin = row.getByRole("button", { name: "Unpin chat" });
  await pin.click();
  await expect(unpin).toBeVisible();
  await expect(page.getByRole("menu")).toHaveCount(0);
  // The pressed pin keeps the focus a click gave it, but the actions go
  // with the pointer: only the pinned mark stays.
  await page.mouse.move(0, 0);
  await expect(more).toHaveCSS("opacity", "0");
  await expect(unpin).toHaveCSS("opacity", "1");
  await link.hover();
  await unpin.click();
  await expect(pin).toBeVisible();
  await page.mouse.move(0, 0);
  await expect(pin).toHaveCSS("opacity", "0");
  await expect(more).toHaveCSS("opacity", "0");

  // From the keyboard the pin keeps its focus as the row moves to the top.
  await link.focus();
  await page.keyboard.press("Tab");
  await expect(pin).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(unpin).toBeFocused();
  await page.keyboard.press("Enter");
  await expect(pin).toBeFocused();
  await page.keyboard.press("Escape");
  await link.blur();

  // With reduced motion nothing slides and nothing pans: the actions are simply there, and the
  // title stays at its start, cut, its tooltip saying it whole.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.mouse.move(0, 0);
  await link.hover();
  const reduced = await titleStarts(row);
  expect(new Set(reduced.starts)).toStrictEqual(new Set([atRest]));
  const stayed = await along();
  expect(stayed).toBe(0);
  expect(
    reduced.times.every((time) =>
      time.split(",").every((part) => part.trim() === "0s")
    )
  ).toBe(true);
});
