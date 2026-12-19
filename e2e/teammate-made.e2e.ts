import { expect } from "@playwright/test";

import { test } from "./csp.ts";
import { peopleIn } from "./people.ts";

test.use({ trace: "retain-on-failure" });
test("an owner rehearses, assigns and reviews the same draft on Home and at the Desk", async ({
  pageOf,
}) => {
  const { member } = peopleIn("teammateMade");
  const page = await pageOf(member);
  const press = async (name: string) => {
    await page.getByRole("button", { name, exact: true }).click();
  };
  const field = (name: string) =>
    page.getByRole("textbox", { name, exact: true });
  await page.goto("/teammates?view=new&from=answers");
  await expect(
    page.getByRole("button", { name: "Create teammate" })
  ).toBeDisabled();
  await press("Try a sample");
  await expect(
    page.getByText("Which subscription do you want to move?")
  ).toBeVisible({ timeout: 30_000 });
  await press("Create teammate");
  await expect(page).toHaveURL(/teammates\?item=tm_/u);
  const desk = page.url();
  await page.locator("summary").filter({ hasText: "Assign work" }).click();
  await field("To").fill("buyer@example.com");
  await field("Subject").fill("Subscription transfer");
  await field("What do you need?").fill(
    "Can the buyer move their subscription?"
  );
  await press("Assign work");
  const reply = "Which subscription do you want to move?";
  await expect(field("Draft")).toHaveValue(reply, { timeout: 30_000 });
  await page.goto("/inbox");
  const card = page.getByText("Needs approval", { exact: true }).first();
  await card.click();
  await expect(field("Draft")).toHaveValue(reply);
  await field("Draft").fill("Which plan do you want to move?");
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await press("Copy draft");
  await expect(
    page.getByText("Copied to clipboard", { exact: true })
  ).toBeVisible();
  expect(
    await page.evaluate(async () => await navigator.clipboard.readText())
  ).toBe("Which plan do you want to move?");
  await press("Redraft");
  await expect(field("Draft")).toHaveValue(reply, { timeout: 30_000 });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(desk);
  await press("Subscription transfer");
  await expect(field("Draft")).toHaveValue(reply);
  await press("Dismiss");
  await expect(page.getByText("No drafts to review")).toBeVisible();
});
