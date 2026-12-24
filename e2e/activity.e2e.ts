import { readFile } from "node:fs/promises";

import { expect } from "@playwright/test";

import { test } from "./csp.ts";
import { saidOf, toItem } from "./inbox.ts";
import { apiOf, peopleIn } from "./people.ts";

// The Activity page: an admin grants one App's permission request on
// Home and declines another, finds the approval in the audit log with
// its details, and exports what the log's filters match. Search, export
// and the grant themselves are core's tests, a grant refused once another
// version was published since the list was read among them
// (apps/core/test/app-version-approval.test.ts).

test("an admin approves a permission request, finds it in the audit log, and exports it", async ({
  pageOf,
}) => {
  const { admin, builder } = peopleIn("activity");
  // Two Apps ask to read the Brain: each row names one request.
  const appName = `Board pack ${crypto.randomUUID()}`;
  const brainApp = `Board notes ${crypto.randomUUID()}`;
  const { core, api } = apiOf(builder);
  let approved: string;
  try {
    const { id: appId } = await api.apps.create({
      name: appName,
      description: "Reads the board pack",
    });
    ({ id: approved } = await api.permissions.request({
      subject: { type: "app", appId },
      object: { type: "platform" },
      actions: ["brain"],
      binding: "BRAIN",
    }));
    const { id: brainAppId } = await api.apps.create({
      name: brainApp,
      description: "Reads the Brain for the board meeting",
    });
    await api.permissions.request({
      subject: { type: "app", appId: brainAppId },
      object: { type: "platform" },
      actions: ["brain"],
      binding: "BRAIN",
    });
  } finally {
    core[Symbol.dispose]();
  }
  const page = await pageOf(admin);
  await page.clock.install();
  // An admin's permission requests wait on Home, among other tests'.
  await page.goto("/inbox");
  const reading = await toItem(
    page,
    new RegExp(`^Grant ${appName}: brain on Company Brain, read only\\.`, "u")
  );
  await reading.getByRole("button", { name: "Details" }).click();
  await expect(reading).toContainText("Version to review: None live");
  await reading.getByRole("button", { name: "Grant it" }).click();
  await expect(
    saidOf(page).filter({
      hasText: `Approved: Grant ${appName}: brain on Company Brain, read only.`,
    })
  ).toHaveCount(1);
  // Settled, its card leaves a line where it was, saying so.
  await expect(reading.getByRole("heading")).toHaveText(/^Approved · /u);
  await expect(reading.getByRole("button", { name: "Grant it" })).toHaveCount(
    0
  );

  const recalling = await toItem(
    page,
    new RegExp(`^Grant ${brainApp}: brain on Company Brain, read only\\.`, "u")
  );
  // Just after a card left, Home takes no press on another: no person is that quick.
  await page.clock.fastForward(1000);
  await recalling.getByRole("button", { name: "Decline" }).click();
  await expect(
    saidOf(page).filter({ hasText: `Declined: Grant ${brainApp}` })
  ).toHaveCount(1);
  await expect(recalling.getByRole("heading")).toHaveText(/^Declined · /u);
  await expect(recalling.getByRole("button", { name: "Decline" })).toHaveCount(
    0
  );

  // The approval is in the log, found by what it granted, once the log has
  // taken its events from core's outbox, which it does in the background.
  const reader = apiOf(admin);
  try {
    await expect
      .poll(async () => {
        const { records } = await reader.api.audit.search({
          targetId: approved,
        });
        return new Set(records.map(({ event }) => event?.action));
      })
      .toStrictEqual(new Set(["permission.granted", "permission.requested"]));
  } finally {
    reader.core[Symbol.dispose]();
  }
  // A link to the audit trail keeps its filters: the events about the
  // request, by its ID, shown as a chip under the bar.
  await page.goto(`/settings/audit?target=${approved}`);
  await expect(page.getByText(`About: ${approved}`)).toBeVisible();
  // Each event in words, by who did it and to what kind of thing.
  const rows = page.getByRole("table", { name: "Events" }).getByRole("row");
  const granted = rows.filter({ hasText: "Granted a permission" });
  await expect(granted).toHaveCount(1);
  await expect(granted).toContainText("Permission");
  await expect(rows.filter({ hasText: "Asked for a permission" })).toHaveCount(
    1
  );
  // A press anywhere on the row opens its details, over the trail.
  await granted.locator("[data-row-target]").click();
  await expect(
    page
      .getByRole("dialog", { name: "Event details" })
      .locator('[data-slot="key-value-item"]')
      .filter({ hasText: "Requested by" })
  ).toContainText(builder.userId);
  await page.keyboard.press("Escape");

  // Narrowed to grants, the request drops out; the action is taken as
  // core takes it, whatever its case and a trailing dot.
  await page.goto(
    `/settings/audit?target=${approved}&action=${encodeURIComponent("Permission.Granted.")}`
  );
  await expect(page.getByText("Event: Granted a permission")).toBeVisible();
  await expect(granted).toHaveCount(1);
  await expect(rows.filter({ hasText: "Asked for a permission" })).toHaveCount(
    0
  );

  // Export says what it holds, then downloads it, as CSV unless JSON is
  // chosen.
  const downloading = page.waitForEvent("download");
  await page.getByRole("button", { name: "Export" }).click();
  const exporting = page.getByRole("dialog", {
    name: "Export the audit trail",
  });
  await expect(exporting).toContainText("Event: Granted a permission");
  await exporting.getByRole("button", { name: "Download" }).click();
  const download = await downloading;
  expect(download.suggestedFilename()).toMatch(/^audit-log-.+\.csv$/u);
  const csv = await readFile(await download.path(), "utf-8");
  const lines = csv.trimEnd().split("\r\n");
  expect(lines).toHaveLength(2);
  expect(lines[0]).toMatch(/^seq,received_at,at,type,action,/u);
  expect(lines[1]).toContain(",permission,permission.granted,");
  expect(lines[1]).toContain(approved);

  // Text that can't start an action is dropped, not refused by core, and
  // so is a day no calendar has, rather than searched as the next month's:
  // the leap day stays the start, and the stretch is open at its end.
  await page.goto(
    `/settings/audit?target=${approved}&action=${encodeURIComponent("no such action!")}&from=2024-02-29&to=2099-02-29`
  );
  await expect(page.getByText(`About: ${approved}`)).toBeVisible();
  const chips = page.locator('[data-slot="badge"]');
  await expect(chips.filter({ hasText: /^Events?: /u })).toHaveCount(0);
  await expect(chips.filter({ hasText: / to /u })).toHaveText([
    "Feb 29, 2024 to …",
  ]);
  await expect(granted).toHaveCount(1);
  await expect(page.getByRole("alert").filter({ hasText: /\S/u })).toHaveCount(
    0
  );
});

test("an admin erases a removed App’s retained data from its audit event after confirming its name", async ({
  pageOf,
}) => {
  const { admin, builder } = peopleIn("activity");
  const owner = apiOf(builder);
  const reader = apiOf(admin);
  try {
    const { id, name } = await owner.api.apps.create({
      name: `Accounts\r\n${crypto.randomUUID()}`,
    });
    await owner.api.apps.archive(id);
    await owner.api.apps.remove(id);
    const actions = async () => {
      const { records } = await reader.api.audit.search({ targetId: id });
      return records.map(({ event }) => event?.action);
    };
    await expect.poll(actions).toContain("app.removed");
    const page = await pageOf(admin);
    await page.goto(`/settings/audit?target=${id}`);
    await page
      .getByRole("row")
      .filter({ hasText: "Removed an App" })
      .locator("[data-row-target]")
      .click();
    await page.getByRole("button", { name: "Erase retained data" }).click();
    const dialog = page.getByRole("dialog", {
      name: `Erase ${JSON.stringify(name)}’s retained data?`,
    });
    const confirm = dialog.getByRole("button", { name: "Erase for good" });
    await dialog.getByRole("textbox").fill(name);
    await expect(confirm).toBeDisabled();
    await dialog.getByRole("textbox").fill(JSON.stringify(name));
    await confirm.click();
    await expect(dialog).toBeHidden();
    await expect.poll(actions).toContain("brain.memory.erased");
  } finally {
    owner.core[Symbol.dispose]();
    reader.core[Symbol.dispose]();
  }
});
