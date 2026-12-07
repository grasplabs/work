import { expect, test } from "@playwright/test";
import { z } from "zod";

/** What the seed made (apps/admin/test/e2e-seed.ts): a client whose core answers. */
const seededSchema = z.object({ clientId: z.string() });

// A company's Flow in a real browser: a step moved from the keyboard by its
// handle, the focus staying on the handle through the move, as the only
// sortable list in the repository does it; then saved, and read back in
// that order from its Grasp after a reload. The presets, what can't work
// and taking it back are the component test's (apps/admin/src/admin/
// flow.test.tsx); what core keeps is core's (apps/core/test/
// onboarding-flow.test.ts).
test("staff move a step of a company's flow from the keyboard, save it, and read it back in that order", async ({
  page,
  request,
}) => {
  const response = await request.post("/__e2e/seed");
  expect(response.status()).toBe(200);
  const { clientId } = seededSchema.parse(await response.json());
  await page.goto(`/organizations/${clientId}/steps?tab=flow`, {
    waitUntil: "networkidle",
  });
  const main = page.getByRole("main");
  const save = main.getByRole("button", { name: "Save flow" });
  await expect(save).toBeDisabled();

  // The admin's steps in their order, by their handles' names.
  const order = async () =>
    await main
      .getByRole("button", { name: /^Move /u })
      .evaluateAll((handles) =>
        handles.map((handle) => handle.getAttribute("aria-label"))
      );
  const before = await order();
  const moved = before.indexOf("Move Team leads");
  const handle = main.getByRole("button", { name: "Move Team leads" });
  // Picked up by its handle, one place up, put down: the keys go wherever
  // the focus is, and it stays on the handle all the way.
  await handle.focus();
  await page.keyboard.press("Space");
  await page.keyboard.press("ArrowUp");
  await expect(handle).toBeFocused();
  await page.keyboard.press("Space");
  const after = [...before];
  after.splice(moved - 1, 0, ...after.splice(moved, 1));
  await expect.poll(order).toStrictEqual(after);
  await expect(handle).toBeFocused();

  // Saved, it is what the company's Grasp keeps, and it reads back so.
  await save.click();
  await expect(
    main.getByText("This is what the company’s Grasp keeps.")
  ).toBeVisible();
  await page.reload({ waitUntil: "networkidle" });
  await expect.poll(order).toStrictEqual(after);
  await expect(main.getByRole("switch", { name: "Team leads" })).toBeChecked();
});
