import { expect } from "@playwright/test";
import type { FrameLocator } from "@playwright/test";

import { testApp } from "../apps/core/test/app-definitions.ts";
import {
  accrualsCsv,
  boardCsv,
  boardFiles,
  boardTables,
  boards,
} from "../scripts/seed/pages.ts";
import { test } from "./csp.ts";
import { apiOf, peopleIn, release } from "./people.ts";
import type { Person } from "./people.ts";

// A demo company's board App (scripts/seed/pages.ts), released with its
// records: a record moved to another stage shows there at once, with the
// stage counts, before core has even had the change (an optimistic
// update, packages/runtime's client-optimistic.ts), and stays there once
// core's own results arrive; an accrual added through the month-end
// close's form shows in its list and total as it is sent, the form clear
// and usable. Every case of how an update goes is core's test
// (apps/core/test/page-client-optimistic.test.ts), and every case of the
// form the kit's (packages/app-kit/test/form-instant.test.tsx).

const name = "Opportunity-to-Cash";

/** The count the board's card for `stage` shows. */
const countOf = (appPage: FrameLocator, stage: string) =>
  appPage.locator('[data-slot="card"]', {
    has: appPage.getByText(stage, { exact: true }),
  });

/** The demo App `called`, its board released with the seed's records: its ID. */
const boardApp = async (builder: Person, called = name): Promise<string> => {
  const board = boards[called];
  if (board === undefined) {
    throw new Error(`The seed has no board for ${called}`);
  }
  const { core, api } = apiOf(builder);
  let app: string;
  try {
    ({ id: app } = await api.apps.create({
      name: `${called} ${crypto.randomUUID().slice(0, 8)}`,
    }));
    const { version } = await release(
      api,
      app,
      testApp({ name: called, tables: boardTables(board) }, boardFiles(board))
    );
    const imported = await api.apps.data.import(app, board.table, {
      version,
      ...boardCsv(board),
    });
    expect(imported.ok).toBeTruthy();
    if (board.accruals !== undefined) {
      const accrued = await api.apps.data.import(app, "accruals", {
        version,
        ...accrualsCsv(board),
      });
      expect(accrued.ok).toBeTruthy();
    }
  } finally {
    core[Symbol.dispose]();
  }
  return app;
};

test("a record moved to another stage shows there, with the counts, before core answers", async ({
  pageOf,
}) => {
  const { builder } = peopleIn("optimisticBoard");
  const app = await boardApp(builder);

  const page = await pageOf(builder);
  // The change is held on its way to core until the test lets it go.
  const { promise: letGo, resolve } = Promise.withResolvers<null>();
  let held = 0;
  await page.route("**/api/app-functions/**", async (route) => {
    if ((route.request().postData() ?? "").includes("board.setStage")) {
      held += 1;
      await letGo;
    }
    await route.continue();
  });
  await page.goto(`/apps/${app}/full`);
  const appPage = page.frameLocator('iframe[title="App"]');
  await expect(
    appPage.getByRole("heading", { name: "Advice pipeline" })
  ).toBeVisible({ timeout: 20_000 });
  await expect(countOf(appPage, "Proposal")).toContainText("2");
  await expect(countOf(appPage, "Paid")).toContainText("2");
  await test.info().attach("before the change", {
    body: await page.screenshot(),
    contentType: "image/png",
  });

  await appPage
    .getByRole("button", { name: "Edit Stage for Pension review" })
    .click();
  await appPage
    .getByRole("combobox", { name: "Edit Stage for Pension review" })
    .selectOption("paid");
  await expect.poll(() => held).toBe(1);

  // Core hasn't had the change yet: the page shows it all the same, as
  // done, with nothing loading and the cell usable.
  await expect(
    appPage.getByRole("button", { name: "Edit Stage for Pension review" })
  ).toHaveText("Paid");
  await expect(appPage.locator('[data-slot="spinner"]')).toHaveCount(0);
  await expect(countOf(appPage, "Proposal")).toContainText("1");
  await expect(countOf(appPage, "Paid")).toContainText("3");
  await test.info().attach("before core answers", {
    body: await page.screenshot(),
    contentType: "image/png",
  });

  resolve(null);
  await expect(
    appPage.getByRole("button", { name: "Edit Stage for Pension review" })
  ).toHaveText("Paid");
  await expect(countOf(appPage, "Proposal")).toContainText("1");
  await expect(countOf(appPage, "Paid")).toContainText("3");
  await test.info().attach("after core answered", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
});

test("a record's counts stay right when a move fails and the next move from where it showed lands", async ({
  pageOf,
}) => {
  const { builder } = peopleIn("optimisticBoard");
  const app = await boardApp(builder);
  const page = await pageOf(builder);
  // Each move is held on its way to core until the test lets it go; the
  // first is then refused, as core refuses a change it won't make.
  const moves: { held: Promise<null>; refuse: boolean }[] = [];
  const first = Promise.withResolvers<null>();
  const second = Promise.withResolvers<null>();
  moves.push(
    { held: first.promise, refuse: true },
    { held: second.promise, refuse: false }
  );
  let arrived = 0;
  await page.route("**/api/app-functions/**", async (route) => {
    if (!(route.request().postData() ?? "").includes("board.setStage")) {
      await route.continue();
      return;
    }
    const move = moves[arrived];
    arrived += 1;
    await move?.held;
    if (move?.refuse === true) {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          result: {
            ok: false,
            error: {
              code: "deal.locked",
              message: "This deal is locked by finance.",
              category: "domain",
              retryable: false,
              requestId: "e2e",
            },
          },
          provenance: null,
          manifestHash: null,
        }),
      });
      return;
    }
    await route.continue();
  });
  await page.goto(`/apps/${app}/full`);
  const appPage = page.frameLocator('iframe[title="App"]');
  await expect(countOf(appPage, "Proposal")).toContainText("2", {
    timeout: 20_000,
  });
  const cell = appPage.getByRole("button", {
    name: "Edit Stage for Pension review",
  });
  const choice = appPage.getByRole("combobox", {
    name: "Edit Stage for Pension review",
  });

  // Proposal → Won, then at once Won → Paid, while the first is held.
  await cell.click();
  await choice.selectOption("won");
  await expect(cell).toHaveText("Won");
  await cell.click();
  await choice.selectOption("paid");
  await expect(cell).toHaveText("Paid");
  await expect.poll(() => arrived).toBe(1);
  // The first is refused; the second, sent after it, is still held: the
  // record shows as moved from Proposal to Paid, counted so.
  first.resolve(null);
  await expect.poll(() => arrived).toBe(2);
  await expect(countOf(appPage, "Proposal")).toContainText("1");
  await expect(countOf(appPage, "Won")).toContainText("1");
  await expect(countOf(appPage, "Paid")).toContainText("3");
  second.resolve(null);
  await expect(countOf(appPage, "Proposal")).toContainText("1");
  await expect(countOf(appPage, "Won")).toContainText("1");
  await expect(countOf(appPage, "Paid")).toContainText("3");
  await expect(cell).toHaveText("Paid");
});

test("an accrual added through the form shows in the list and the total as it is sent, the form clear and usable", async ({
  pageOf,
}) => {
  const { builder } = peopleIn("optimisticBoard");
  const app = await boardApp(builder, "Record-to-Report");
  const page = await pageOf(builder);
  // The accrual is held on its way to core until the test lets it go.
  const { promise: letGo, resolve } = Promise.withResolvers<null>();
  let held = 0;
  await page.route("**/api/app-functions/**", async (route) => {
    if ((route.request().postData() ?? "").includes("accruals.add")) {
      held += 1;
      await letGo;
    }
    await route.continue();
  });
  await page.goto(`/apps/${app}/full`);
  const appPage = page.frameLocator('iframe[title="App"]');
  const card = appPage.locator('[data-slot="card"]', {
    has: appPage.getByText("Accruals", { exact: true }),
  });
  const entries = card.getByRole("listitem");
  await expect(card).toContainText("€4,812.50", { timeout: 20_000 });
  await expect(entries).toHaveCount(2);
  await card
    .getByRole("button", { name: "Add accrual" })
    .scrollIntoViewIfNeeded();
  await test.info().attach("before the add", {
    body: await page.screenshot(),
    contentType: "image/png",
  });

  await card.getByLabel("Description").fill("Legal advice, December");
  await card.getByLabel("Amount (€)").fill("1500");
  await card.getByRole("button", { name: "Add accrual" }).click();
  await expect.poll(() => held).toBe(1);

  // Core hasn't had it yet: the entry and the total show all the same,
  // the form is empty again and usable, and nothing says it is saving.
  // The new entry stands in for core's row, so its own Delete waits.
  const remove = card.getByRole("button", {
    name: "Delete Legal advice, December",
  });
  await expect(entries.first()).toContainText("Legal advice, December");
  await expect(remove).toBeDisabled();
  await expect(entries).toHaveCount(3);
  await expect(card).toContainText("€6,312.50");
  await expect(card.getByLabel("Description")).toHaveValue("");
  await expect(card.getByLabel("Description")).toBeEnabled();
  await expect(card.getByRole("button", { name: "Add accrual" })).toBeEnabled();
  await expect(appPage.locator('[data-slot="spinner"]')).toHaveCount(0);
  await test.info().attach("before core answers", {
    body: await page.screenshot(),
    contentType: "image/png",
  });

  const answered = page.waitForResponse(
    (response) =>
      response.url().includes("/api/app-functions/") &&
      (response.request().postData() ?? "").includes("accruals.add")
  );
  resolve(null);
  const response = await answered;
  expect(response.ok()).toBeTruthy();
  await expect(entries).toHaveCount(3);
  await expect(card).toContainText("€6,312.50");
  await expect(entries.first()).toContainText("Legal advice, December");
  // Core's row has taken its place: its Delete works.
  await expect(remove).toBeEnabled();
  await test.info().attach("after core answered", {
    body: await page.screenshot(),
    contentType: "image/png",
  });
});
