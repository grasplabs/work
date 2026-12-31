import { createHmac, randomBytes } from "node:crypto";

import { eventSourceHeaders } from "@grasp-os/shared/event-sources";
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { coreAnswers } from "./core-answers.ts";
import { test } from "./csp.ts";
import { inboxList, showAll, toItem } from "./inbox.ts";
import { approvalDrawn, modelScripts } from "./model-scripts.ts";
import { peopleIn } from "./people.ts";
import type { Person } from "./people.ts";
import { toastSaying } from "./said.ts";
import { dockedChat } from "./side-chat.ts";
import { origin } from "./stack.ts";

// An independent workflow, end to end, as its people make and use it: a
// builder starts it from Chat, saying what they want done, and
// Grasp's chat draws it once they say Build it (the stack's scripted
// model saves an invoice approval, a person's decision, as its draft,
// e2e/model-scripts.ts); the builder publishes it with Publish in its
// bar; an admin names who answers its decision in its Settings' What it
// may use; the builder starts a run from the menu beside Test, naming the
// approver, who opens the decision from Home and answers on its own page,
// confirmed in Grasp's own dialog: its link, which anyone
// else who opens it only sees isn't for them; and the run ends with their
// answer. Then a webhook: an admin adds a webhook in Workflows, the builder
// starts the workflow on its events, the admin grants that request from
// Home, and an event signed with the source's secret starts a run.

/** A turn of the agent's, its model's calls and the tools they call. */
const agentTurn = { timeout: 30_000 };

/** A read from core on a loaded stack, or a run's next step. */
const pageRead = { timeout: 15_000 };

/** A run's next step, as pages read again until they show it. */
const untilItHappens = { timeout: 45_000 };

// Never tried again, as the serial journeys aren't (playwright.config.ts):
// a flaky journey shows as itself, with the trace of the run that failed,
// and a failing one costs its part one attempt of its long wait, not three.
// Each action waits as long as a read: one that never can fails as
// itself, not as the whole test's timeout.
test.use({ trace: "retain-on-failure", actionTimeout: pageRead.timeout });
test.describe.configure({ retries: 0 });

/** What the plan calls the workflow: its title, which its page is headed by. */
const planned = "Invoice approval";

/**
 * A new workflow's name, as Build it makes one from the plan: what the
 * Home still calls it by.
 */
const newName = String.raw`[a-z\d-]+-[\da-f]{6}`;

/** Picks `person` in the open list of people, teams and roles on `page`. */
const pick = async (page: Page, person: Person): Promise<void> => {
  await page
    .getByPlaceholder("Search people, teams and roles")
    .fill(person.email);
  await page.getByRole("option", { name: "Person" }).click();
};

/**
 * Opens on Home the decision a run of workflow `name` asks:
 * read again until it is there, as Home reads once and the run asks
 * on its own time, after its start or delivery was answered.
 */
const decisionIn = async (page: Page, name: string): Promise<void> => {
  const listed = inboxList(page)
    .getByRole("link")
    .filter({ hasText: new RegExp(name, "u") })
    .first();
  await expect(async () => {
    await page.goto("/inbox");
    await showAll(page);
    // However long a read takes: then it is listed, or not yet.
    await expect(listed).toBeVisible(pageRead);
  }).toPass(untilItHappens);
  await listed.click();
};

/**
 * Makes a new workflow saying what it should do, which Grasp's chat draws
 * as the approval on its canvas, and publishes it, its first version, as the
 * builder on `page`: its ID and name.
 */
const drawnAndPublished = async (
  page: Page
): Promise<{ workflow: string; name: string }> => {
  const core = coreAnswers(page);
  await page.goto("/");
  const start = page.getByLabel("Your question");
  await start.fill(modelScripts.drawsApproval.opener);
  await expect(
    page.getByRole("button", { name: "Send", exact: true })
  ).toBeEnabled(pageRead);
  await start.press("Enter");
  // Nothing is made until Build it: then it lands on the workflow, where
  // Grasp draws it in the chat docked beside it.
  await expect(page).toHaveURL(/\/chats\/[^/?]+$/u, pageRead);
  await expect(
    page.getByText("Which process do you want to automate?")
  ).toBeVisible(agentTurn);
  const ask = page.getByRole("textbox", { name: "Ask Grasp" });
  await ask.fill("Approve each invoice: the approver I name decides on it.");
  await expect(
    page.getByRole("button", { name: "Send", exact: true })
  ).toBeEnabled(pageRead);
  await ask.press("Enter");
  const plan = page.getByRole("region", {
    name: "Here's what Grasp will make",
  });
  await plan.getByRole("button", { name: "Build it" }).click(agentTurn);
  // A general chat stays where it is and builds what the plan made; its card
  // opens the workflow once ready.
  await expect(page.getByText(approvalDrawn)).toBeVisible(agentTurn);
  await plan.getByRole("link", { name: "Open workflow" }).click(pageRead);
  await expect(page).toHaveURL(/\/workflows\/[^/?]+$/u, pageRead);
  await expect(
    page.getByRole("heading", { level: 1, name: planned, exact: true })
  ).toBeAttached(pageRead);
  const workflow = new URL(page.url()).pathname.split("/").at(-1) ?? "";

  const diagram = page.getByRole("region", { name: "Diagram", exact: true });
  await expect(
    diagram
      .getByRole("listitem", { name: /approve/iu })
      .getByRole("button")
      .first()
  ).toBeVisible(pageRead);

  // Publish, in its bar, makes the draft its first version.
  await dockedChat(page);
  await page
    .getByRole("button", { name: "Publish", exact: true })
    .filter({ visible: true })
    .click(pageRead);
  await core.answerTo(["drafts", "publish"], async () => {
    await page
      .getByRole("dialog", { name: /^Publish /u })
      .getByRole("button", { name: "Publish", exact: true })
      .click(pageRead);
  });
  // Then the page reads its data again, and confirms publication.
  await expect(toastSaying(page, / is published/u)).toBeVisible(pageRead);
  return { workflow, name: newName };
};

/** A Standard Webhooks signature of `body` with `secret` (`whsec_…`). */
const signed = (secret: string, id: string, timestamp: string, body: string) =>
  `v1,${createHmac(
    "sha256",
    Buffer.from(secret.replace(/^whsec_/u, ""), "base64")
  )
    .update(`${id}.${timestamp}.${body}`)
    .digest("base64")}`;

test("a builder draws an approval with Grasp, an admin names who answers it, the run ends with the approver's answer, and a signed webhook starts another", async ({
  pageOf,
}) => {
  // Its longest waits, one after another: 16 page reads (15 s each),
  // the agent's turn (30 s), and three rereads until a run asks or ends
  // (45 s each): 405 s, before its clicks.
  test.setTimeout(420_000);
  const { builder, admin, decider } = peopleIn("workflowDrawnDecides");
  const page = await pageOf(builder);
  const { workflow, name } = await drawnAndPublished(page);

  // Its decision waits for an admin to name who answers it.
  const asAdmin = await pageOf(admin);
  await asAdmin.goto(`/workflows/${workflow}?view=settings&section=files`);
  const waiting = asAdmin.getByRole("region", {
    name: "Waiting for your approval",
  });
  await waiting
    .getByRole("button", { name: "Add who answers" })
    .click(pageRead);
  await pick(asAdmin, decider);
  await waiting
    .getByRole("button", { name: "Approve permission for “Ask for approval”" })
    .click();
  await expect(asAdmin.getByText("Approved: “Ask for approval”.")).toBeVisible(
    pageRead
  );

  // The builder starts a run from the menu beside Test, naming the approver.
  await page.reload();
  await page.getByRole("button", { name: "More run options" }).click(pageRead);
  await page.getByRole("menuitem", { name: /^Run live version/u }).click();
  const start = page.getByRole("dialog", { name: "Start a run" });
  await start.getByLabel("invoice").fill("INV-42");
  // Picked from the organization's people, never typed as an ID. Everyone
  // the stack signs in is called Person, and a starter sees names, not
  // emails: told apart by the end of the ID each goes by, and found by it,
  // as a long list draws only its first people until one scrolls.
  const approver = start.getByRole("combobox", { name: "approver" });
  const idEnd = decider.userId.slice(-6);
  await approver.fill(idEnd);
  await page.getByRole("option", { name: `ID …${idEnd}` }).click();
  await expect(approver).toHaveValue(`Person (ID …${idEnd})`);
  await start.getByRole("button", { name: "Start the run" }).click();
  await expect(
    start.getByText("The run started. It is listed with the workflow's runs.")
  ).toBeVisible(pageRead);
  await start.getByRole("button", { name: "Close" }).first().click();
  await expect(start).toHaveCount(0);

  // The approver finds the decision on Home.
  const asDecider = await pageOf(decider);
  await decisionIn(asDecider, name);
  // Opened beside the list, to be answered there: what it asks.
  await expect(
    asDecider
      .getByRole("article", { name: new RegExp(name, "u") })
      .getByRole("heading", { name: "Approve invoice INV-42" })
  ).toBeVisible(pageRead);
  // Its page is the decision's link: opened by anyone else, it only says
  // it isn't theirs. The approver answers it there.
  const decision = (
    new URL(asDecider.url()).searchParams.get("item") ?? ""
  ).replace(/^decision:/u, "");
  const link = `/decisions/${decision}`;
  await page.goto(link);
  await expect(
    page.getByText("This decision is for someone else to answer.")
  ).toBeVisible(pageRead);
  await asDecider.goto(link);
  await expect(
    asDecider.getByRole("heading", { name: "Approve invoice INV-42" })
  ).toBeVisible(pageRead);
  await asDecider.getByRole("button", { name: "Add a comment" }).click();
  const comment = asDecider.getByLabel("Comment (optional)");
  const confirmation = asDecider.getByRole("dialog", {
    name: "Confirm your approval",
  });
  // Approved with a comment, confirmed in Grasp's own dialog.
  await comment.fill("Paid on time.");
  await asDecider.getByRole("button", { name: "Approve" }).click();
  await expect(confirmation).toContainText("Paid on time.");
  await confirmation.getByRole("button", { name: "Confirm" }).click();
  await expect(
    asDecider
      .getByRole("status")
      .filter({ hasText: /^Approved by Person on /u })
  ).toBeVisible(pageRead);
  // Focus stayed on the card's heading as the dialog closed, through the outcome.
  await expect(
    asDecider.locator("[data-item-heading]", {
      hasText: "Approve invoice INV-42",
    })
  ).toBeFocused();

  // The run ends with their answer: its list is read once, so read again
  // until the engine has finished it.
  const run = page.getByRole("row").nth(1);
  await expect(async () => {
    await page.goto(`/workflows/${workflow}?view=runs`);
    await expect(run).toBeVisible(pageRead);
    await expect(run).toContainText("Done", { timeout: 1000 });
  }).toPass(untilItHappens);
  // Its own page leads with the answer the approver gave.
  await run.getByRole("button").first().click();
  await expect(page).toHaveURL(/\/runs\/[^/?]+$/u, pageRead);
  await expect(
    page.getByRole("heading", { name: "What it returned" })
  ).toBeVisible(pageRead);
  // Each part of it by its name, in one list: the answer and its comment.
  const term = (label: string) =>
    page.getByRole("term").filter({ hasText: new RegExp(`^${label}$`, "u") });
  const result = page
    .locator('[data-slot="key-value-list"]')
    .filter({ has: term("Status") });
  const returned = (label: string) =>
    result
      .locator('[data-slot="key-value-item"]')
      .filter({ has: term(label) })
      .getByRole("definition");
  await expect(returned("Status")).toHaveText("approved", pageRead);
  await expect(returned("Comment")).toHaveText("Paid on time.");
  await page.goBack();

  // A webhook: an admin adds one, its secret shown once.
  const sourceName = `Invoices ${randomBytes(4).toString("hex")}`;
  await asAdmin.goto("/workflows/webhooks");
  await asAdmin
    .getByRole("button", { name: "Add a webhook" })
    .first()
    .click(pageRead);
  const adding = asAdmin.getByRole("dialog");
  await adding.getByLabel("Name").fill(sourceName);
  await adding.getByRole("button", { name: "Next" }).click();
  // Each value stands in a snippet, beside the button that copies it.
  const copied = (button: string) =>
    adding
      .locator('[data-slot="snippet"]')
      .filter({ has: asAdmin.getByRole("button", { name: button }) })
      .locator('[data-slot="snippet-value"]');
  const secret = (await copied("Copy the secret").textContent()) ?? "";
  const url = (await copied("Copy the URL").textContent()) ?? "";
  await adding.getByRole("button", { name: "Done" }).click();

  // The builder starts the workflow on its invoices, from When it runs, a
  // row of its Settings that opens its triggers in a dialog.
  await page.goto(`/workflows/${workflow}`);
  await page
    .getByRole("button", { name: "Settings", exact: true })
    .click(pageRead);
  await page.getByRole("button", { name: /^When it runs: /u }).click(pageRead);
  // Nothing starts it on its own yet: its dialog offers what can at once.
  const adder = page.getByRole("dialog", { name: "When it runs" });
  await adder
    .getByRole("button", { name: "From a webhook", exact: true })
    .click(pageRead);
  await adder.getByRole("combobox", { name: "Webhook", exact: true }).click();
  await page.getByRole("option", { name: sourceName }).click();
  await adder
    .getByRole("textbox", { name: "Event name", exact: true })
    .fill("invoice.received");
  await adder.getByRole("button", { name: "Set up webhook" }).click();
  const triggers = page.getByRole("region", {
    name: "What starts it",
    exact: true,
  });
  await expect(triggers.getByText("Needs approval")).toBeVisible(pageRead);

  // Its start waits for an admin, who allows it from Home: the request
  // asks to let the workflow start, by its title.
  await asAdmin.goto("/inbox");
  const grant = await toItem(
    asAdmin,
    new RegExp(`^Let ${planned} start when its webhook is called\\?`, "u")
  );
  await grant.getByRole("button", { name: "Allow" }).click();
  // Settled, its card leaves a line where it was, saying so.
  await expect(grant.getByRole("heading")).toHaveText(
    /^Approved · /u,
    pageRead
  );
  await expect(grant.getByRole("button", { name: "Allow" })).toHaveCount(0);
  await page.goto(`/workflows/${workflow}?view=settings&section=triggers`);
  await expect(
    page.getByText(`On invoice.received events from ${sourceName}`)
  ).toBeVisible(pageRead);
  await expect(triggers.getByText("Needs approval")).toHaveCount(0);

  // An event signed with the source's secret starts a run.
  const body = JSON.stringify({
    type: "invoice.received",
    data: { invoice: "INV-43", approver: `person:${decider.userId}` },
  });
  const id = `msg_${randomBytes(8).toString("hex")}`;
  const timestamp = String(Math.floor(Date.now() / 1000));
  const delivered = await fetch(new URL(url, origin), {
    method: "POST",
    headers: {
      "content-type": "application/json",
      [eventSourceHeaders.id]: id,
      [eventSourceHeaders.timestamp]: timestamp,
      [eventSourceHeaders.signature]: signed(secret, id, timestamp, body),
    },
    body,
  });
  expect(delivered.status).toBeLessThan(300);
  // Its run asks the approver, as the one started by hand did.
  await decisionIn(asDecider, name);
  await expect(
    asDecider
      .getByRole("article", { name: new RegExp(name, "u") })
      .getByRole("heading", { name: "Approve invoice INV-43" })
  ).toBeVisible(pageRead);
});

test("New workflow carries its planning chat into the draft it builds", async ({
  pageOf,
}) => {
  const page = await pageOf(peopleIn("workflowDrawnDecides").builder);
  await page.goto("/workflows/new");
  const ask = page.getByRole("textbox", { name: "New workflow", exact: true });
  await ask.fill(modelScripts.drawsApproval.opener);
  await ask.press("Enter");
  await expect(
    page.getByText("Which process do you want to automate?")
  ).toBeVisible(agentTurn);
  await expect(page).toHaveURL(/\/workflows\/new\?chat=.+/u);
  await ask.fill("Approve each invoice: the approver I name decides on it.");
  await ask.press("Enter");
  await page
    .getByRole("button", { name: "Build it", exact: true })
    .click(agentTurn);
  await expect(page).toHaveURL(/\/workflows\/[^/?]+$/u, pageRead);
  await expect(
    page.getByRole("heading", { level: 1, name: planned, exact: true })
  ).toBeAttached(pageRead);
  const dock = await dockedChat(page);
  await expect(dock.getByText(approvalDrawn)).toBeVisible(agentTurn);
  await expect(
    page
      .getByRole("region", { name: "Diagram", exact: true })
      .getByRole("listitem", { name: /approve/iu })
      .getByRole("button", { name: /^Approve /u })
  ).toBeVisible(pageRead);
});
