import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { coreAnswers } from "./core-answers.ts";
import { test } from "./csp.ts";
import {
  modelScripts,
  orderCheckPlanned,
  orderCheckSaid,
} from "./model-scripts.ts";
import { peopleIn } from "./people.ts";
import { toastSaying } from "./said.ts";
import { dockedChat } from "./side-chat.ts";

// One workflow made and changed both ways, chat and canvas, until it runs:
// its builder plans an order check under New workflow, which Grasp draws
// (the stack's scripted model, e2e/model-scripts.ts, through the agent's
// own tools); lowers the amount that stops an order on the canvas; then
// asks in the chat for another wait and another answer, which keeps what was
// changed by hand; publishes it; and runs it on two orders. One of 700 is
// accepted by the draft as Grasp first drew it, and stops only by the
// change made by hand; one of 300 comes back with the answer the chat
// changed. It calls nothing outside itself, so nobody approves anything.

/** A turn of the agent's, its model's calls and the tools they call. */
const agentTurn = { timeout: 30_000 };

/** A read from core on a loaded stack, or a run's next step. */
const pageRead = { timeout: 15_000 };

/** A run to its end, its waits among it. */
const runEnds = { timeout: 45_000 };

test.use({ actionTimeout: pageRead.timeout });

/** The card of the step called `title` on the canvas on `page`. */
const stepOn = (page: Page, title: string) =>
  page
    .getByRole("region", { name: "Diagram", exact: true })
    .getByRole("listitem", { name: title, exact: true })
    .getByRole("button")
    .first();

/** Starts the live version on an order of `amount`, and opens its run. */
const runOn = async (
  page: Page,
  order: string,
  amount: number
): Promise<void> => {
  await page.getByRole("button", { name: "More run options" }).click(pageRead);
  await page.getByRole("menuitem", { name: /^Run live version/u }).click();
  const start = page.getByRole("dialog", { name: "Start a run" });
  await start.getByLabel("order").fill(order);
  await start.getByLabel("amount").fill(String(amount));
  await start.getByRole("button", { name: "Start the run" }).click();
  await start.getByRole("button", { name: "Open the run" }).click(pageRead);
  await expect(page).toHaveURL(/\/runs\/[^/?]+$/u, pageRead);
};

test("a builder makes a workflow in chat, changes it on the canvas and in chat again, and its live runs follow both changes", async ({
  pageOf,
}) => {
  // Its longest waits, one after another: three turns of the agent's (30 s
  // each), a dozen page reads (15 s each) and two runs (45 s each).
  test.setTimeout(360_000);
  const page = await pageOf(peopleIn("workflowDrawnDecides").builder);
  const core = coreAnswers(page);

  const term = (label: string) =>
    page.getByRole("term").filter({ hasText: new RegExp(`^${label}$`, "u") });
  /** What a run returned as `label`, in the one list of what it did. */
  const returned = (label: string) =>
    page
      .locator('[data-slot="key-value-list"]')
      .filter({ has: term("Order") })
      .locator('[data-slot="key-value-item"]')
      .filter({ has: term(label) })
      .getByRole("definition");

  // Planned in chat, and drawn once its builder says Build it.
  await page.goto("/workflows/new");
  const plan = page.getByRole("textbox", { name: "New workflow", exact: true });
  await plan.fill(modelScripts.checksOrders.opener);
  await plan.press("Enter");
  await expect(
    page.getByText("From which amount should a person look at an order first?")
  ).toBeVisible(agentTurn);
  await plan.fill("Over 1,000. Accept the others.");
  await plan.press("Enter");
  await page
    .getByRole("button", { name: "Build it", exact: true })
    .click(agentTurn);
  await expect(page).toHaveURL(/\/workflows\/(?!new)[^/?]+$/u, pageRead);
  const address = new URL(page.url()).pathname;
  await expect(
    page.getByRole("heading", { level: 1, name: orderCheckPlanned })
  ).toBeAttached(pageRead);
  const chat = await dockedChat(page);
  await expect(chat.getByText(orderCheckSaid.drawn)).toBeVisible(agentTurn);

  // By hand, on the canvas: a smaller order stops too.
  const settings = page.getByLabel("Step", { exact: true });
  const amount = settings.getByLabel("Compare Amount with", { exact: true });
  await stepOn(page, "Is it a large order?").click(pageRead);
  await expect(amount).toHaveValue("1,000");
  await core.answerTo(["workflowResources", "edit"], async () => {
    await amount.fill("500");
    await amount.press("Enter");
  });

  // In the chat again, about what the draft is by then.
  const ask = chat.getByRole("textbox");
  await ask.fill("Wait one more second, then answer that it is ready to ship.");
  await ask.press("Enter");
  await expect(chat.getByText(orderCheckSaid.changed)).toBeVisible(agentTurn);
  await expect(stepOn(page, "Wait one more second")).toBeVisible(pageRead);

  // Both changes are the draft's, read anew.
  await page.reload();
  await expect(stepOn(page, "Wait one more second")).toBeVisible(pageRead);
  await stepOn(page, "Is it a large order?").click();
  await expect(amount).toHaveValue("500");
  await page.keyboard.press("Escape");
  await expect(settings).toHaveCount(0);

  await dockedChat(page);
  const publish = page
    .getByRole("button", { name: "Publish", exact: true })
    .filter({ visible: true });
  // Held a while at the very end of its box, on the edge of the stage: the
  // button must not draw in from under the pointer and lose the press.
  const { width, height } = await publish.evaluate((button) => {
    const box = button.getBoundingClientRect();
    return { width: box.width, height: box.height };
  });
  await publish.click({
    delay: 215,
    position: { x: width - 0.5, y: height / 2 },
  });
  await core.answerTo(["drafts", "publish"], async () => {
    await page
      .getByRole("dialog", { name: /^Publish /u })
      .getByRole("button", { name: "Publish", exact: true })
      .click(pageRead);
  });
  await expect(toastSaying(page, / is published/u)).toBeVisible(pageRead);

  // 700 is under the 1,000 Grasp drew and over the 500 set by hand.
  await runOn(page, "A-700", 700);
  await expect(
    page.getByText("A person looks at this order first.").first()
  ).toBeVisible(runEnds);
  await expect(
    page.getByRole("heading", { name: "What it returned" })
  ).toHaveCount(0);

  // 300 goes on, through the wait and to the answer the chat added.
  await page.goto(address);
  await runOn(page, "B-300", 300);
  await expect(
    page.getByRole("heading", { name: "What it returned" })
  ).toBeVisible(runEnds);
  await expect(returned("Order")).toHaveText("B-300", pageRead);
  await expect(returned("Status")).toHaveText("ready to ship");
  await page
    .getByRole("button", { name: "Show the paths it could take" })
    .click();
  await expect(
    page
      // Its version by the label it went live with, as everywhere.
      .getByRole("region", {
        name: /^What the run of version \d+\.\d+\.1 did$/u,
      })
      .getByRole("listitem", { name: "Wait one more second", exact: true })
      .getByText("Done", { exact: true })
  ).toBeVisible(pageRead);
});
