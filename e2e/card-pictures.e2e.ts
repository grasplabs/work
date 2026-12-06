import { pageSandbox } from "@grasp-os/shared/pages";
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { publishApp } from "../apps/core/test/app-definitions.ts";
import { skipWhereAppFramesCantOpen } from "./app-frames.ts";
import { test } from "./csp.ts";
import { apiOf, peopleIn } from "./people.ts";
import { tallyFiles } from "./tally-app.ts";

// An App's card picture, in every engine: once a builder has the App's
// workspace open and its published version has none, the browser takes it
// in the background, in a frame of its own (the web app's page-picture.ts)
// that is never seen, reached or laid out (see-through, inert, hidden from
// screen readers, out of the tab order, taking no clicks, moving nothing of
// the page), its page answered with records the model made up for the
// queries it read (here the stack's fake, e2e/model-scripts.ts
// `pictureSamples`), never the App's own; the card shows it, and a later
// open takes none. An App whose page breaks on made-up records keeps its
// card as it was. The policy fixture (csp.ts) fails the test on any policy
// violation, the picture's drawing included.

/** How long a picture may take: an idle moment, the model, settling, drawing. */
const pictured = { timeout: 60_000 };

/** The picture's frame on `page`. */
const pictureFrame = (page: Page) => page.locator('iframe[aria-hidden="true"]');

/** The picture the Apps overview names for App `app`, as `api` reads it. */
const cardPicture = async (
  api: ReturnType<typeof apiOf>["api"],
  app: string
): Promise<string | null | undefined> => {
  const listed = await api.apps.overview();
  return listed.find((overview) => overview.app.id === app)?.picture;
};

test("a builder's workspace takes the picture of the App's published version once, unseen, of made-up records alone", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const { builder } = peopleIn("cardPictures");
  const { core, api } = apiOf(builder);
  const name = `Tally ${crypto.randomUUID().slice(0, 8)}`;
  try {
    const app = await api.apps.create({ name });
    await publishApp(api, app.id, tallyFiles("in the App"));
    const page = await pageOf(builder);
    // The App's own data: one added through its own page.
    await page.goto(`/apps/${app.id}/full`);
    const own = page.frameLocator('iframe[title="App"]');
    await own.getByRole("button", { name: "Add one" }).click();
    await expect(own.locator("output")).toHaveText("1 in the App", {
      timeout: 20_000,
    });

    await page.goto(`/apps/${app.id}`);
    const before = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      height: document.documentElement.scrollHeight,
      scrolled: [window.scrollX, window.scrollY],
    }));
    const picture = pictureFrame(page);
    await expect(picture).toHaveCount(1, pictured);
    // Its page shows the made-up count: never the App's own.
    await expect(
      page.frameLocator('iframe[aria-hidden="true"]').locator("output")
    ).toHaveText("7 in the picture", pictured);
    // A page never holds two frames of one App origin: the picture's
    // address is its own, apart from the draft's preview beside it.
    const origins = page
      .frames()
      .filter((each) => each !== page.mainFrame())
      .map((each) => new URL(each.url()).origin)
      .filter((origin) => origin.startsWith("https:"));
    expect({
      twice: origins.length - new Set(origins).size,
      picture: origins.filter((origin) => origin.includes("//picture-")).length,
    }).toStrictEqual({ twice: 0, picture: 1 });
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
    const during = await page.evaluate(() => ({
      width: document.documentElement.scrollWidth,
      height: document.documentElement.scrollHeight,
      scrolled: [window.scrollX, window.scrollY],
    }));

    expect({ frame, focused, during }).toStrictEqual({
      frame: {
        inert: true,
        tabIndex: "-1",
        sandbox: pageSandbox,
        referrer: "no-referrer",
        named: false,
        position: "fixed",
        opacity: "0",
        pointer: "none",
        behind: "-1",
        clicked: false,
      },
      focused: Array.from({ length: 12 }, () => false),
      during: before,
    });

    // Then it goes, and the card shows the picture of this version.
    await expect(picture).toHaveCount(0, pictured);
    await expect
      .poll(async () => await cardPicture(api, app.id), pictured)
      .toMatch(
        new RegExp(
          `^/api/app-pictures/${encodeURIComponent(app.id)}/1/[^/]+$`,
          "u"
        )
      );
    await page.goto("/apps");
    const shown = page
      .locator("article")
      .filter({ hasText: name })
      .locator(`img[src*="/${app.id}/1/"]`);
    await expect(shown).toBeVisible();
    await expect
      .poll(
        async () =>
          await shown.evaluate((img: HTMLImageElement) => img.naturalWidth)
      )
      .toBe(1280);

    // Opened again: the version has its picture, so core hands none to take.
    await page.goto(`/apps/${app.id}`);
    expect(await api.apps.preview.capture(app.id)).toBeNull();
    await expect(pictureFrame(page)).toHaveCount(0);
  } finally {
    core[Symbol.dispose]();
  }
});

test("an App whose page breaks on made-up records keeps its card as it was", async ({
  pageOf,
}) => {
  skipWhereAppFramesCantOpen();
  const { builder } = peopleIn("cardPictures");
  const { core, api } = apiOf(builder);
  const name = `Tally ${crypto.randomUUID().slice(0, 8)}`;
  const files = tallyFiles("in the App");
  try {
    const app = await api.apps.create({ name });
    await publishApp(api, app.id, {
      ...files,
      files: {
        ...files.files,
        // A page that breaks on any count but its own.
        "src/routes/index.tsx": (
          files.files["src/routes/index.tsx"] ?? ""
        ).replace(
          "const add = useMutation(api.tally.add);",
          'const add = useMutation(api.tally.add);\n  if (count !== undefined && !count.endsWith("in the App")) {\n    throw new Error("Not a count of ours");\n  }'
        ),
      },
    });
    const page = await pageOf(builder);
    await page.goto(`/apps/${app.id}`);
    const picture = pictureFrame(page);
    await expect(picture).toHaveCount(1, pictured);
    await expect(picture).toHaveCount(0, pictured);

    expect(await cardPicture(api, app.id)).toBeNull();
  } finally {
    core[Symbol.dispose]();
  }
});
