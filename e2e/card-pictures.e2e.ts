import { descriptorFromText, standInAnswer } from "@grasp-os/runtime/host";
import { expect } from "@playwright/test";

import { publishApp } from "../apps/core/test/app-definitions.ts";
import { test } from "./csp.ts";
import { writeDraft } from "./draft-writes.ts";
import { emptyChat } from "./new-chats.ts";
import { apiOf, peopleIn } from "./people.ts";
import { tallyFiles } from "./tally-app.ts";

// An App's card picture, in every engine: a good build of its draft, seen
// in its workspace, ends with a picture on its card, taken in the
// background in a frame of its own (the web app's page-picture.ts). That
// frame is never seen, reached or laid out (see-through, inert, hidden
// from screen readers, out of the tab order, taking no clicks, moving
// nothing of the page), and its page only ever shows made-up records
// (`standInAnswer`), made from what the build's queries declare they
// return: never the preview's test data, never the App's. The policy
// fixture (csp.ts) fails the test on any policy violation, the picture's
// drawing included.

/** How long a picture may take: an idle moment, the page's settling, drawing. */
const pictured = { timeout: 60_000 };

test("a good build of an App's draft ends with a picture on its card, taken unseen of made-up records alone", async ({
  pageOf,
}) => {
  const { builder } = peopleIn("cardPictures");
  const { core, api } = apiOf(builder);
  const tag = crypto.randomUUID().slice(0, 8);
  const name = `Tally ${tag}`;
  try {
    const app = await api.apps.create({ name });
    await publishApp(api, app.id, tallyFiles("in the App"));
    const chat = await emptyChat(api, `Build ${tag}`);
    await writeDraft(api, builder.userId, chat, app.id, {
      "server/tally.ts":
        tallyFiles("in the preview").files["server/tally.ts"] ?? "",
    });
    const page = await pageOf(builder);
    await page.goto(`/apps/${app.id}`);
    const preview = page
      .getByRole("region", { name: `${name}, your version` })
      .frameLocator("iframe");
    // The builder's own test data, in the preview they look at.
    await expect(preview.locator("output")).toHaveText("0 in the preview", {
      timeout: 20_000,
    });
    await preview.getByRole("button", { name: "Add one" }).click();
    await expect(preview.locator("output")).toHaveText("1 in the preview");
    const page0 = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      height: document.documentElement.scrollHeight,
      scrolled: [window.scrollX, window.scrollY],
    }));

    // The picture's frame, while it draws.
    const picture = page.locator('iframe[aria-hidden="true"]');
    await expect(picture).toHaveCount(1, pictured);
    const { revision, contracts } = await api.apps.preview.capture(app.id);
    const count = contracts["tally.count"];
    const made = standInAnswer(
      "tally.count",
      count === null || count === undefined
        ? null
        : descriptorFromText(JSON.stringify(count)),
      await page.evaluate(() => document.documentElement.lang)
    );
    // Its page shows the made-up count: never the test data's.
    await expect(
      page.frameLocator('iframe[aria-hidden="true"]').locator("output")
    ).toHaveText(typeof made === "string" ? made : "", pictured);
    const frame = await picture.evaluate((element) => {
      const style = getComputedStyle(element);
      const box = element.getBoundingClientRect();
      const hit = document.elementFromPoint(
        box.left + box.width / 2,
        box.top + box.height / 2
      );
      return {
        inert: element.hasAttribute("inert"),
        tabIndex: element.getAttribute("tabindex"),
        sandbox: element.getAttribute("sandbox"),
        referrer: element.getAttribute("referrerpolicy"),
        named: element.hasAttribute("name"),
        position: style.position,
        opacity: style.opacity,
        pointer: style.pointerEvents,
        behind: style.zIndex,
        clicked: hit === element,
      };
    });
    // Tabbing through the page never lands in it.
    const focused: boolean[] = [];
    for (let press = 0; press < 12; press += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one key after the other
      await page.keyboard.press("Tab");
      // oxlint-disable-next-line no-await-in-loop -- read after each key
      const there = await picture.evaluate(
        (element) => element === document.activeElement
      );
      focused.push(there);
    }
    const pageDuring = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      height: document.documentElement.scrollHeight,
      scrolled: [window.scrollX, window.scrollY],
    }));

    expect({ frame, focused, pageDuring }).toStrictEqual({
      frame: {
        inert: true,
        tabIndex: "-1",
        sandbox: "allow-scripts",
        referrer: "no-referrer",
        named: false,
        position: "fixed",
        opacity: "0",
        pointer: "none",
        behind: "-1",
        clicked: false,
      },
      focused: Array.from({ length: 12 }, () => false),
      pageDuring: page0,
    });

    // Then it goes, and the card shows the picture of this build.
    await expect(picture).toHaveCount(0, pictured);
    await expect
      .poll(async () => {
        const listed = await api.apps.overview();
        return listed.find((overview) => overview.app.id === app.id)?.picture;
      }, pictured)
      .toBe(`/api/app-pictures/${encodeURIComponent(app.id)}/draft`);
    await page.goto("/apps");
    const card = page.locator("article").filter({ hasText: name });
    const shown = card.locator(`img[src$="/${app.id}/draft"]`);
    await expect(shown).toBeVisible();
    await expect
      .poll(
        async () =>
          await shown.evaluate((img: HTMLImageElement) => img.naturalWidth)
      )
      .toBe(1280);
    // Of the build's revision, as core kept it.
    expect(revision).toBeGreaterThan(0);
  } finally {
    core[Symbol.dispose]();
  }
});
