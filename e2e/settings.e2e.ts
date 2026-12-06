import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { callGate } from "./call-gate.ts";
import { test } from "./csp.ts";
import { peopleIn } from "./people.ts";

// Settings in a real browser: what a page reads when the tab's connection
// to core drops, and a scene drawn behind Chat's start. Each section's
// page is the web's component tests (apps/web/src/settings), and what
// core keeps of it core's.

/** A section of the page, by its heading. */
const sectionOf = (page: Page, name: string) =>
  page.getByRole("region", { name, exact: true });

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
  await expect(page.getByText("Couldn't save. Your name is kept.")).toHaveCount(
    0
  );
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
