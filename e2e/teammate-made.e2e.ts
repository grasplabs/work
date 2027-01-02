import { randomUUID } from "node:crypto";

import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { test } from "./csp.ts";
import { maySend, ownMailbox } from "./home-mail.ts";
import { modelScripts, workTaken } from "./model-scripts.ts";
import { apiOf, peopleIn } from "./people.ts";
import type { Person } from "./people.ts";

// A teammate from the first visit to a finished reply: made, given a
// pasted message, its draft checked, copied as it is on screen, finished
// and opened again, on Home and on a phone as well. Copied is what the
// browser put on the clipboard. Then its customers: with a mailbox to send
// from, a reply goes out from there, and comes back as it was with an undo,
// and a link to a customer's reply never shows another's.

test.use({ trace: "retain-on-failure" });

/** What the stand-in model answers every customer. */
const reply = "Which subscription do you want to move?";
const own = "Which plan do you want to move?";

/** Finds things on `page` as a person does, by their names. */
const on = (page: Page) => {
  const main = page.getByRole("main");
  return {
    main,
    press: async (name: string) => {
      await main.getByRole("button", { name, exact: true }).click();
    },
    field: (name: string) => page.getByRole("textbox", { name, exact: true }),
  };
};

/** A teammate of `owner`’s own, asked to answer each of `customers`: its ID and where its work is. */
const teammateFor = async (
  owner: Person,
  customers: readonly { to: string; subject: string }[]
): Promise<{ id: string; work: string }> => {
  const { core, api } = apiOf(owner);
  try {
    const { teammateId, generation } = await api.teammates.create({
      name: "Bea",
      role: "Answer Writer",
      starter: "answers",
      hue: "leaf",
      shape: "cloud",
      variant: null,
      outsideMail: "review",
      playbook: "Ask for what is missing.",
      key: randomUUID(),
    });
    for (const customer of customers) {
      // oxlint-disable-next-line no-await-in-loop -- one after the other, as a person gives them
      await api.teammates.assign({
        teammateId,
        generation,
        ...customer,
        task: "Which plans are there?",
        files: [],
        suggestTimes: false,
        key: randomUUID(),
      });
    }
    return { id: teammateId, work: `/souls?view=work&item=${teammateId}` };
  } finally {
    core[Symbol.dispose]();
  }
};

/** Asks `owner`'s own teammate `name`, the last made of that name, to answer a customer: which one it is. */
const askFor = async (
  owner: Person,
  name: string,
  customer: { to: string; subject: string }
): Promise<string> => {
  const { core, api } = apiOf(owner);
  try {
    const { items } = await api.teammates.list({ view: "mine", limit: 100 });
    const made = items.findLast((each) => each.name === name);
    if (made === undefined) {
      throw new Error(`No Soul called ${name}`);
    }
    const { teammateId } = made;
    const { generation } = await api.teammates.get({ teammateId });
    await api.teammates.assign({
      teammateId,
      generation,
      ...customer,
      task: "Can we move it?",
      files: [],
      suggestTimes: false,
      key: randomUUID(),
    });
    return teammateId;
  } finally {
    core[Symbol.dispose]();
  }
};

test("an owner makes a teammate, gives it a message and checks, copies, finishes and dismisses its reply", async ({
  pageOf,
}) => {
  const { member } = peopleIn("teammateMade");
  const page = await pageOf(member);
  const { main, press, field } = on(page);

  // Stephen moves on the first page, which this run's machine draws too
  // slowly: there are still pictures instead.
  await page.emulateMedia({ reducedMotion: "reduce" });
  // Nobody yet but Stephen.
  await page.goto("/souls");
  const line = main.getByRole("list", { name: "My Souls" });
  await main
    .getByRole("link", { name: "New Soul", exact: true })
    .first()
    .click();
  // A name and a look are all it needs, on a phone as well.
  const window = page.viewportSize() ?? { width: 1280, height: 720 };
  await page.setViewportSize({ width: 390, height: 700 });
  const dialog = page.getByRole("dialog", { name: "New Soul" });
  await dialog.getByRole("textbox", { name: "Name", exact: true }).fill("Ada");
  await dialog.getByRole("radio", { name: "Cloud" }).check();
  const create = dialog.getByRole("button", { name: "Create", exact: true });
  await expect(create).toBeInViewport({ ratio: 1 });
  await create.click();
  // Its own chat opens, where it says hello and asks what to help with.
  await expect(page).toHaveURL(/chats\//u, { timeout: 30_000 });
  await page.setViewportSize(window);
  await page.emulateMedia({ reducedMotion: null });
  await expect(main.getByText(/I’m Ada 👋$/u)).toBeVisible();
  await expect(
    main.getByText("What would you like me to help with most?")
  ).toBeVisible();
  const answer = main.getByRole("radio", {
    name: modelScripts.takesWork.opener,
  });
  await expect(answer).toBeEnabled();
  // The box takes any other answer.
  const message = field("Message Ada…");
  await message.fill("Can you help with a subscription transfer?");
  await expect(message).toHaveText(
    "Can you help with a subscription transfer?"
  );
  await message.fill("");
  await expect(message).toHaveText("");
  // One press is its work from then on, and it starts on it at once.
  await answer.click();
  await expect(main.getByText(workTaken.said)).toBeVisible({ timeout: 30_000 });
  // In that same answer, each app that connects its mail, by core's catalog.
  const connect = (name: string) =>
    main.getByRole("button", { name: `Connect ${name}`, exact: true });
  const google = connect("Google Workspace");
  await expect(connect("Microsoft 365")).toBeVisible();
  await expect(google).toBeVisible();
  // A press signs them in from here. Google can't be here, as this company has
  // none: its card says so, in a chat they never left.
  await google.click();
  await expect(
    main.getByText("Grasp can't connect or change this service right now.")
  ).toBeVisible();
  await expect(google).toBeEnabled();
  await expect(page).toHaveURL(/chats\//u);
  // Behind its name: what it does, how it works, and the way to its own page.
  await press("About Ada");
  await page.getByRole("link", { name: "Open Ada’s page" }).click();
  await expect(page).toHaveURL(/souls\?item=tm_/u);
  await expect(main.getByText(workTaken.role).first()).toBeVisible();
  // Its chat opens by a press on it anywhere, as it was.
  await main.getByRole("button", { name: "Chat with Ada" }).click();
  await expect(page).toHaveURL(/chats\//u);
  await page.reload();
  await expect(
    main.getByText("What would you like me to help with most?")
  ).toBeVisible();
  await expect(main.getByText(workTaken.said)).toBeVisible();
  await main.getByRole("link", { name: "Back to Souls" }).click();
  await expect(line.getByRole("link", { name: /^Ada/u })).toBeVisible();

  // A customer's message comes in, and its reply is ready to check.
  const item = await askFor(member, "Ada", {
    to: "buyer@example.com",
    subject: "Subscription transfer",
  });
  const ada = `/souls?view=work&item=${item}`;
  // Everyone sees everyone's, and another may be called Ada: a try before this one's.
  const hers = line.locator(`a[href*="${item}"]`);
  await page.goto(ada);
  await expect(field("The reply")).toHaveValue(reply, { timeout: 30_000 });
  // It names itself in the address, for a bookmark to find it again.
  await expect(page).toHaveURL(/draft=tmdraft_/u);
  // A link from before the page moved leads on to the same work.
  await page.goto(ada.replace("/souls", "/teammates"));
  await expect(field("The reply")).toHaveValue(reply);
  await expect(page).toHaveURL(new RegExp(`/souls\\?.*${item}`, "u"));

  // Home has the same draft, by its customer and subject. What is written
  // in it there is what is copied.
  await page.goto("/souls");
  await expect(
    line.getByRole("link", { name: "Ada, 1 ready for you" }).and(hers)
  ).toBeVisible();
  await page.goto("/inbox");
  await main.getByRole("link", { name: "Subscription transfer" }).click();
  await expect(field("The reply")).toHaveValue(reply);
  await field("The reply").fill(own);
  // A browser that keeps it from the clipboard: nothing was copied, and nothing says so.
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: undefined,
    });
  });
  await press("Copy");
  await expect(page.getByText(/^Copying didn’t work/u)).toBeVisible();
  await page.reload();
  await expect(field("The reply")).toHaveValue(reply);
  await expect(main.getByRole("button", { name: "Done" })).toBeHidden();

  await field("The reply").fill(own);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await press("Copy");
  const copied = page.getByText("Copied for buyer@example.com.");
  await expect(copied).toBeVisible();
  expect(
    await page.evaluate(async () => await navigator.clipboard.readText())
  ).toBe(own);
  // Words of the page copied since: that reply isn't on the clipboard any more.
  await main.getByRole("heading").first().selectText();
  await page.keyboard.press("ControlOrMeta+c");
  await expect(copied).toBeHidden();
  await expect(page.getByText("You copied this earlier.")).toBeVisible();

  // Finished on a phone, and opened again.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(ada);
  await expect(main.getByText(/^You copied an edited version/u)).toBeVisible();
  await press("Done");
  // What they copied is what the customer got, so that is what stands here.
  await expect(field("The reply")).toBeHidden();
  await expect(main.getByText(/^You copied an edited version/u)).toBeVisible();
  await expect(main.getByText(own)).toBeVisible();
  await press("Undo");
  await expect(field("The reply")).toHaveValue(own);

  // Written again with what should change, then not used after all.
  await press("Redraft");
  await field("What should change?").fill("Shorter");
  await field("What should change?").press("Enter");
  // Taken: it may be written again before anybody could read that it is.
  await expect(field("What should change?")).toBeHidden();
  await expect(field("The reply")).toHaveValue(reply, { timeout: 30_000 });
  await press("Dismiss");
  await expect(main.getByText("Dismissed", { exact: true })).toBeVisible();
  await page.goto("/souls");
  await expect(hers).toBeVisible();
  // Where the window is too low for the whole page, it scrolls.
  await page.setViewportSize({ width: 390, height: 400 });
  await hers.scrollIntoViewIfNeeded();
  await expect(hers).toBeInViewport({ ratio: 1 });
});

test("an owner sends a reply from their own mailbox and takes it back, and a link to a customer who is gone shows no one else's", async ({
  pageOf,
}) => {
  const { sender } = peopleIn("teammateMade");
  const { id: beaId, work: bea } = await teammateFor(sender, [
    { to: "buyer@example.com", subject: "Subscription transfer" },
    { to: "other@example.com", subject: "Another customer" },
  ]);
  const page = await pageOf(sender);
  const { main, press, field } = on(page);

  // Both replies are ready to check. The links to the first: its teammate's, and Home's.
  const line = main.getByRole("list", { name: "My Souls" });
  await page.goto("/souls");
  await expect(
    line
      .getByRole("link", { name: "Bea, 2 ready for you" })
      .and(line.locator(`a[href*="${beaId}"]`))
  ).toBeVisible({ timeout: 30_000 });
  await page.goto(bea);
  await expect(page).toHaveURL(/draft=tmdraft_/u);
  const transfer = main.getByRole("button", {
    name: /Subscription transfer/u,
  });
  const heading = main.getByRole("heading", {
    name: "Subscription transfer",
    exact: true,
  });
  await expect(transfer.or(heading)).toBeVisible();
  if (await transfer.isVisible()) {
    await transfer.click();
  }
  await expect(heading).toBeVisible();
  await expect(page).toHaveURL(/draft=tmdraft_/u);
  const theirs = page.url();
  await page.goto("/inbox");
  await main.getByRole("link", { name: "Subscription transfer" }).click();
  await expect(page).toHaveURL(/inbox\?item=/u);
  const onHome = page.url();
  await page.goto(theirs);
  await expect(field("The reply")).toHaveValue(reply);
  await press("Dismiss");
  await expect(main.getByText("Dismissed", { exact: true })).toBeVisible();

  // The link Home had to it says it is gone, and lights no one else's.
  await page.goto(onHome);
  await expect(
    main.getByText("This isn’t waiting for you any more.")
  ).toBeVisible();
  const other = main.getByRole("link", { name: "Another customer" });
  await expect(other).toBeVisible();
  await expect(other).not.toHaveAttribute("aria-current", "page");
  await press("See what waits");
  await expect(
    main.getByText("This isn’t waiting for you any more.")
  ).toBeHidden();
  await expect(other).toHaveAttribute("aria-current", "page");
  await expect(field("The reply")).toHaveValue(reply);
  // Who has a mailbox sends it from here, and has the words back while it waits to go.
  await ownMailbox(sender, `${sender.userId}@acme.test`);
  await maySend(sender);
  await page.goto(bea);
  await expect(field("Subject")).toHaveValue("Another customer");
  await field("The reply").fill(own);
  await press("Send");
  await expect(
    main.getByText("Sending to other@example.com").first()
  ).toBeVisible();
  await expect(field("The reply")).toBeHidden();
  await press("Undo");
  await expect(field("The reply")).toHaveValue(own);

  // The customer's data goes: a link to their reply says so, and shows no one else's.
  await press("Details");
  await field("The customer’s email address").fill("buyer@example.com");
  await page.getByRole("button", { name: "Remove this customer" }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Remove" })
    .click();
  await expect(page.getByRole("alertdialog")).toBeHidden();
  await page.goto(theirs);
  await expect(
    main.getByText("This request is no longer available.")
  ).toBeVisible();
  await expect(field("The reply")).toBeHidden();
});
