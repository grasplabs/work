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
import {
  answered,
  callGate,
  makesCall,
  requestIn,
  withCall,
} from "./call-gate.ts";
import { test } from "./csp.ts";
import { apiOf, peopleIn, release } from "./people.ts";
import type { Person } from "./people.ts";

// A demo company's board App (scripts/seed/pages.ts), released with its
// records: a record moved to another stage shows there at once, with the
// stage counts, before core's answer to the change comes back (an
// optimistic update, packages/runtime's client-optimistic.ts), and stays
// there once core's own results arrive; an accrual added through the
// month-end close's form shows in its list and total as it is sent, the
// form clear and usable. Every case of how an update goes is core's test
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
  // Core's answer to the change is held on its way back until the test
  // lets it go, and so is what core pushes meanwhile, the board's live
  // results among it: until then only the optimistic update can show it.
  const gate = await callGate(page, "board.setStage", { pushes: true });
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

  gate.hold();
  await appPage
    .getByRole("button", { name: "Edit Stage for Pension review" })
    .click();
  await appPage
    .getByRole("combobox", { name: "Edit Stage for Pension review" })
    .selectOption("paid");
  await expect.poll(() => gate.stalled()).toBe(1);

  // Neither core's answer nor its live results have come back yet: the
  // page shows the change all the same, as done, with nothing loading and
  // the cell usable.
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

  gate.release();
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
  // Each move's answer is held on its way back until the test lets it
  // go; core refuses the first for real, as it refuses a change it won't
  // make: it names a stage the board doesn't have.
  const moves: { held: Promise<null>; refuse: boolean }[] = [];
  const first = Promise.withResolvers<null>();
  const second = Promise.withResolvers<null>();
  moves.push(
    { held: first.promise, refuse: true },
    { held: second.promise, refuse: false }
  );
  let arrived = 0;
  await page.routeWebSocket("**/rpc", (socket) => {
    const server = socket.connectToServer();
    // Each move's answer, by the number Cap'n Web gives its call.
    const held = new Map<number, Promise<null>>();
    let calls = 0;
    socket.onMessage((message) => {
      let sent = String(message);
      if (makesCall.test(sent)) {
        calls += 1;
        if (requestIn(sent, "board.setStage") !== undefined) {
          const move = moves[arrived];
          arrived += 1;
          if (move !== undefined) {
            held.set(calls, move.held);
          }
          if (move?.refuse === true) {
            sent = withCall(sent, "board.setStage", (call) => ({
              ...call,
              args: {
                ...(typeof call.args === "object" && call.args !== null
                  ? call.args
                  : {}),
                stage: "frozen",
              },
            }));
          }
        }
      }
      server.send(sent);
    });
    server.onMessage((message) => {
      const id = answered(message);
      const wait = id === undefined ? undefined : held.get(id);
      if (wait === undefined) {
        socket.send(message);
        return;
      }
      void (async () => {
        await wait;
        socket.send(message);
      })();
    });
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
  // Core's answer to the add is held on its way back until the test lets
  // it go, and so is what core pushes meanwhile, the accruals' live
  // results among it: until then only the optimistic update can show it.
  const gate = await callGate(page, "accruals.add", { pushes: true });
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
  gate.hold();
  await card.getByRole("button", { name: "Add accrual" }).click();
  await expect.poll(() => gate.stalled()).toBe(1);

  // Neither core's answer nor its live results have come back yet: the
  // entry and the total show all the same, the form is empty again and
  // usable, and nothing says it is saving. The new entry stands in for
  // core's row, so its own Delete waits.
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

  gate.release();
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
