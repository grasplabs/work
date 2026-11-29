import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { callGate } from "./call-gate.ts";
import { test } from "./csp.ts";
import { apiOf, peopleIn, signInAs } from "./people.ts";

// Settings, as in the prototype: the workspace's sections for admins, the
// account's for everyone, listed beside the section. Billing's details and
// emails are kept by core and changed here by the admin; what core has
// nothing for yet (a plan, a card, invoices) shows the prototype's empty
// state, and can't be changed. The devices a person is signed in on can be
// signed out one by one. Members, Models, AI spend and the audit trail have tests
// of their own (web, models, activity).

/** A section of the page, by its heading. */
const sectionOf = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true });

test("an admin opens Settings on the workspace, and each section from the sidebar", async ({
  pageOf,
}) => {
  const { admin } = peopleIn("settings");
  const page = await pageOf(admin);
  await page.goto("/settings");
  await expect(page).toHaveURL(/\/settings\/workspace$/u);
  const nav = page.getByRole("navigation", { name: "Settings" });

  // The name and time zone are the admin's to change (e2e/web.e2e.ts
  // changes them, so this test doesn't pin their values).
  const organization = sectionOf(page, "Organization");
  await expect(
    organization.getByRole("button", { name: "Edit the name" })
  ).toBeEnabled();
  await expect(organization).toContainText("European Union");
  await expect(
    sectionOf(page, "Settings").getByRole("combobox", { name: "Time zone" })
  ).toBeEnabled();

  await nav.getByRole("link", { name: "Billing" }).click();
  await expect(page).toHaveURL(/\/settings\/billing$/u);
  await expect(sectionOf(page, "Plan")).toContainText("Current plan");
  // The billing details are the admin's to keep, saved whole from their
  // card's dialog.
  const billing = sectionOf(page, "Billing information");
  await billing
    .getByRole("button", { name: "Edit billing information" })
    .click();
  const dialog = page.getByRole("dialog", { name: "Billing information" });
  await dialog.getByLabel("VAT number").fill("nl123456789b01");
  await dialog.getByLabel("Billing email").fill("finance@acme.test");
  await dialog.getByRole("button", { name: "Save" }).click();
  await expect(dialog).toBeHidden();
  {
    const { core, api } = apiOf(admin);
    try {
      await expect
        .poll(async () => {
          const { email, vatNumber } = await api.orgSettings.billing();
          return { email, vatNumber };
        })
        .toStrictEqual({
          email: "finance@acme.test",
          vatNumber: "NL123456789B01",
        });
    } finally {
      core[Symbol.dispose]();
    }
  }
  // As core keeps them, on the card.
  await page.reload();
  await expect(billing).toContainText("NL123456789B01");
  await expect(billing).toContainText("finance@acme.test");

  await nav.getByRole("link", { name: "Security" }).click();
  await expect(page).toHaveURL(/\/settings\/security$/u);
  await expect(sectionOf(page, "Devices")).toContainText("This device");
});

test("someone signs out a device of theirs from Security, and its session ends", async ({
  pageOf,
}) => {
  const { member } = peopleIn("ownSessions");
  // Their other device: signed in again, from Node rather than this browser.
  const elsewhere = await signInAs(member.email);
  const page = await pageOf(member);
  await page.goto("/settings/security");
  const devices = sectionOf(page, "Devices");
  const signOuts = devices.getByRole("button", { name: /^Sign out/u });
  const rows = devices.getByRole("listitem");
  await expect(rows).toHaveCount(2);
  await expect(devices.getByText("This device", { exact: true })).toBeVisible();
  // This one signs out from the person menu, not here.
  await expect(signOuts).toHaveCount(1);

  // It asks first.
  await signOuts.click();
  await page
    .getByRole("alertdialog", { name: "Sign out this device?" })
    .getByRole("button", { name: "Sign out" })
    .click();
  await expect(rows).toHaveCount(1);
  await expect(signOuts).toHaveCount(0);
  await expect(devices.getByText("This device", { exact: true })).toBeVisible();
  const { core, api } = apiOf({ cookie: elsewhere });
  try {
    await expect(api.whoami()).rejects.toThrow();
  } finally {
    core[Symbol.dispose]();
  }
});

test("what a page reads when the tab's connection to core drops is read again on the next, and a change on its way says it may have gone through, made once", async ({
  pageOf,
}) => {
  const { member } = peopleIn("connectionDrops");
  const page = await pageOf(member);

  // Security's devices are read as the page opens; the socket closes
  // before core's answer reaches the page, as when Cloudflare ends the
  // invocation that holds it. The page reads them again on the next
  // connection and shows them, saying nothing of the drop.
  const devicesRead = await callGate(page, '["sessions","list"]');
  devicesRead.hold();
  await page.goto("/settings/security");
  await expect.poll(devicesRead.stalled).toBe(1);
  await devicesRead.drop();
  const devices = sectionOf(page, "Devices");
  await expect(devices.getByText("This device", { exact: true })).toBeVisible();
  expect({
    reads: devicesRead.made(),
    connections: devicesRead.connections(),
  }).toStrictEqual({ reads: 2, connections: 2 });
  await expect(
    page.getByText("Grasp can't be reached right now. Try again in a moment.")
  ).toHaveCount(0);

  // Their name goes to core, which takes it, and the socket closes before
  // its answer is back: the page can't know it went, so it says so, and
  // makes it no second time. Loaded again, it shows what core took.
  const renamed = `Drop ${crypto.randomUUID().slice(0, 8)}`;
  const nameSaved = await callGate(page, '["setName"]');
  await page.goto("/settings/profile");
  const name = page.getByRole("textbox", { name: "Name" });
  await expect(name).toBeEditable();
  nameSaved.hold();
  await name.fill(renamed);
  await name.press("Enter");
  await expect.poll(nameSaved.stalled).toBe(1);
  await nameSaved.drop();
  // One sentence: the row's own, that it didn't save, would contradict it.
  await expect(
    page.getByText(
      "The connection to Grasp dropped before this was confirmed. It may have gone through: check before you try again."
    )
  ).toHaveCount(1);
  await expect(
    page.getByText("Could not save. Your name is kept.")
  ).toHaveCount(0);
  expect(nameSaved.made()).toBe(1);
  await page.reload();
  await expect(name).toHaveValue(renamed);
});

test("someone chooses a scene in Appearance, and Chat draws it behind its start", async ({
  pageOf,
}) => {
  const { admin } = peopleIn("settings");
  const page = await pageOf(admin);
  await page.goto("/settings/appearance");
  // Chosen by sight: the tile's radio, in a row that scrolls sideways.
  await page.getByRole("radio", { name: "Cliffs" }).check({ force: true });
  await page.goto("/");
  const canvas = page.locator(
    '[data-slot="backdrop"][data-backdrop="cliffs"] [data-slot="backdrop-canvas"]'
  );
  await expect
    .poll(async () => Number((await canvas.getAttribute("data-drawn")) ?? "0"))
    .toBeGreaterThan(1);
});
