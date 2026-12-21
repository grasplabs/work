import { expect } from "@playwright/test";

import { test } from "./csp.ts";
import { peopleIn } from "./people.ts";

// The Brain, end to end: a person opens it from the sidebar on its overview
// and opens a page from its shelf. Every deployment's brain has its board in
// front, with its Vision, whatever core holds yet, so that is the way in.
// What the brain is built from is core's test (apps/core/test/brain.test.ts);
// how it is built, the brain's own (apps/web/src/brain/*.test.ts).

/** How long a page of the brain may take to read the brain. */
const brainRead = { timeout: 15_000 };

test("a person opens the brain's overview from the sidebar and opens a page from its shelf", async ({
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

  // The overview's shelf, its Vision page first.
  const vision = main.getByRole("link", { name: "Vision page" });
  await expect(vision).toBeVisible(brainRead);
  await vision.click();
  await expect(page).toHaveURL(/\/brain\/vision$/u);
  await expect(
    page.getByRole("heading", { level: 1, name: "Vision page" })
  ).toBeVisible();

  // The mark opens Home. Chat has its own row in the sidebar.
  await page.getByRole("link", { name: "Grasp", exact: true }).click();
  await expect(page).toHaveURL(/\/inbox$/u);
  const navigation = page.getByRole("navigation", { name: "Main" });
  await expect(
    navigation.getByRole("link", { name: /^Home\b/u })
  ).toHaveAttribute("aria-current", "page");
  await navigation.getByRole("link", { name: "Chat", exact: true }).click();
  await expect(page).toHaveURL(/\/$/u);
});
