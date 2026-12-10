import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { test } from "./csp.ts";
import { peopleIn } from "./people.ts";

// The Brain, end to end: a person opens it from the sidebar on its still
// drawing, goes into the board by pointing at the drawing and by the list
// beside it, chooses its Vision there, opens it, and comes back to it
// chosen. Every deployment's brain has its board in front, with its
// Vision, whatever core holds yet, so that is the way in. What the brain
// is built from is core's test (apps/core/test/brain.test.ts); how it is
// built, drawn and laid out, the brain's own (apps/web/src/brain/*.test.ts).

/** How long a page of the brain may take to read the brain. */
const brainRead = { timeout: 15_000 };

/**
 * Where on the screen the board's first mark stands: a point just inside
 * where its outline starts (a square's corner, a circle's left edge),
 * through the drawing's place on the screen.
 */
const boardMark = async (page: Page): Promise<{ x: number; y: number }> =>
  await page.evaluate(() => {
    const svg = document.querySelector("[data-brain-map] svg");
    const ink = document.querySelector(
      '[data-brain-map] path[data-ink="known"]'
    );
    const moves = /M(?<x>[\d.-]+),(?<y>[\d.-]+)/u.exec(
      ink?.getAttribute("d") ?? ""
    )?.groups;
    if (!(svg instanceof SVGSVGElement) || moves === undefined) {
      throw new Error("The drawing has no mark that is known");
    }
    const at = new DOMPoint(
      Number(moves.x) + 1,
      Number(moves.y) + 1
    ).matrixTransform(svg.getScreenCTM() ?? undefined);
    // What the pointer meets there is the board's outline, the mark letting it through.
    const met = document.elementFromPoint(at.x, at.y);
    if (!(met instanceof SVGElement && met.dataset.region === "frontal")) {
      throw new Error(`The board's mark meets ${met?.outerHTML.slice(0, 120)}`);
    }
    return { x: at.x, y: at.y };
  });

test("a person goes into the board by its drawing and by the list, chooses its Vision there, opens it and comes back to it chosen", async ({
  pageOf,
}) => {
  const { member } = peopleIn("brain");
  const page = await pageOf(member);
  await page.goto("/");

  await page
    .getByRole("navigation", { name: "Main" })
    .getByRole("link", { name: "Brain", exact: true })
    .click();
  await expect(page).toHaveURL(/\/brain$/u);
  const main = page.getByRole("main");
  const list = main.getByRole("table", {
    name: "The brain's regions, counted",
  });
  await expect(list.getByRole("link", { name: "Board" })).toBeVisible(
    brainRead
  );

  // The drawing: a click on one of the board's marks goes into the board, as one on its outline does.
  // Once the page has come in: the way from the last one stands over it while it runs.
  await page.waitForFunction(
    () => !document.documentElement.matches(":active-view-transition")
  );
  const mark = await boardMark(page);
  await page.mouse.click(mark.x, mark.y);
  await expect(page).toHaveURL(/\/brain\?region=frontal$/u);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/brain$/u);

  // The list beside the drawing, the way in for the keys too.
  await list.getByRole("link", { name: "Board" }).click();
  await expect(page).toHaveURL(/\/brain\?region=frontal$/u);
  await expect(
    main.getByRole("heading", { level: 1, name: "Board" })
  ).toBeFocused();

  // The Vision chosen: shown under the plate, in the address in place of the region alone.
  await main.getByRole("link", { name: "Vision page" }).click();
  await expect(page).toHaveURL(/\/brain\?region=frontal&note=vision$/u);
  const preview = main.getByRole("region", { name: "The note chosen" });
  await expect(
    preview.getByRole("heading", { name: "Vision page" })
  ).toBeVisible();

  // Its own page, and back to it chosen.
  await preview.getByRole("link", { name: "Open the note" }).click();
  await expect(page).toHaveURL(/\/brain\/vision$/u);
  await expect(
    page.getByRole("heading", { level: 1, name: "Vision page" })
  ).toBeVisible();
  await page.goBack();
  await expect(page).toHaveURL(/\/brain\?region=frontal&note=vision$/u);
  await expect(
    main.getByRole("link", { name: "Vision page" }).first()
  ).toBeFocused();

  // Escape steps out: from the note to its region, from the region to the whole brain.
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/brain\?region=frontal$/u);
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/\/brain$/u);

  // The mark in the sidebar is the way home: the chat's start.
  await page.getByRole("link", { name: "Grasp", exact: true }).click();
  await expect(page).toHaveURL(/\/$/u);
});
