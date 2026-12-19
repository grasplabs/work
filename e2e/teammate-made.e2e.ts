import { expect } from "@playwright/test";

import { test } from "./csp.ts";
import { peopleIn } from "./people.ts";

// A teammate from the first visit to a finished reply: made, given a
// pasted message, its draft checked, copied as it is on screen, finished
// and opened again, on Home and on a phone as well.

test.use({ trace: "retain-on-failure" });
test("an owner makes a teammate, gives it a message and checks, copies and finishes its reply", async ({
  pageOf,
}) => {
  const { member } = peopleIn("teammateMade");
  const page = await pageOf(member);
  const main = page.getByRole("main");
  const press = async (name: string) => {
    await main.getByRole("button", { name, exact: true }).click();
  };
  const field = (name: string) =>
    page.getByRole("textbox", { name, exact: true });
  const reply = "Which subscription do you want to move?";
  const own = "Which plan do you want to move?";

  // Nothing yet: what a teammate is, and the three to choose from.
  await page.goto("/teammates");
  await expect(
    main.getByText(
      "A teammate writes replies for you. You check and send them."
    )
  ).toBeVisible();
  await main.getByRole("link", { name: "Ada" }).click();
  await expect(
    main.getByRole("heading", { name: "Hi, I’m Ada." })
  ).toBeVisible();
  await press("Get started");
  await expect(page).toHaveURL(/teammates\?item=tm_/u);
  await expect(
    main.getByRole("heading", { name: "What’s the first one?" })
  ).toBeVisible();
  const ada = page.url();

  // A pasted message says itself whom it is from and what it is about.
  const box = page.getByRole("textbox", { name: /^Paste their message/u });
  await box.fill(
    "From: buyer@example.com\nSubject: Subscription transfer\n\nCan we move it?"
  );
  await expect(field("To")).toHaveValue("buyer@example.com");
  await expect(field("Subject")).toHaveValue("Subscription transfer");
  // What was begun stands there still after a look elsewhere in Grasp.
  await page.getByRole("link", { name: "Directory", exact: true }).click();
  await expect(
    main.getByRole("heading", { name: "Everyone’s teammates" })
  ).toBeVisible();
  await page.getByRole("link", { name: "Ada", exact: true }).first().click();
  await expect(field("To")).toHaveValue("buyer@example.com");
  await box.press("Enter");
  await expect(field("The reply")).toHaveValue(reply, { timeout: 30_000 });
  await expect(
    page.getByRole("link", { name: /To check.*1 to check/u })
  ).toBeVisible();

  // Home has the same draft, by its customer and subject. What is written
  // in it there is what is copied.
  await page.goto("/inbox");
  await main.getByRole("link", { name: "Subscription transfer" }).click();
  await expect(field("The reply")).toHaveValue(reply);
  await field("The reply").fill(own);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await press("Copy");
  await expect(page.getByText("Copied. Paste it in your mail.")).toBeVisible();
  expect(
    await page.evaluate(async () => await navigator.clipboard.readText())
  ).toBe(own);

  // Finished on a phone, and opened again.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(ada);
  await expect(main.getByText(/^You copied this/u)).toBeVisible();
  await press("Done");
  await press("Undo");
  await expect(field("The reply")).toHaveValue(reply);

  // Written again with what should change, then not used after all.
  await press("Redraft");
  await field("What should change?").fill("Shorter");
  await field("What should change?").press("Enter");
  await expect(main.getByText("Ada is writing…").first()).toBeVisible();
  await expect(field("The reply")).toHaveValue(reply, { timeout: 30_000 });
  await press("Dismiss");
  await expect(main.getByText("Dismissed", { exact: true })).toBeVisible();
  await page.goto("/teammates");
  await expect(main.getByText("Nothing to check right now.")).toBeVisible();
});
