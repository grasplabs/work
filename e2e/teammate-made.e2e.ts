import { randomUUID } from "node:crypto";

import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { test } from "./csp.ts";
import { maySend, ownMailbox } from "./home-mail.ts";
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

  // How a Soul comes into being is a film, which this run's machine draws too
  // slowly: there are still pictures instead, from the first page on.
  await page.emulateMedia({ reducedMotion: "reduce" });
  // Nobody yet but Stephen.
  await page.goto("/souls");
  const line = main.getByRole("list", { name: "My Souls" });
  await main
    .getByRole("link", { name: "New Soul", exact: true })
    .first()
    .click();
  // Only a name, and three answers in their own words.
  await field("What shall we call your new Soul?").fill("Ada");
  await page.keyboard.press("Enter");
  const what = field("Ada it is. What should Ada do for you?");
  await what.fill("Answers customer questions");
  await what.press("Enter");
  // On a phone with its keyboard open, what is asked can still be read.
  const window = page.viewportSize() ?? { width: 1280, height: 720 };
  await page.setViewportSize({ width: 390, height: 500 });
  const asked = main.locator("[data-said]").last();
  await expect(asked).toBeInViewport({ ratio: 1 });
  await expect(asked).toHaveCSS("opacity", "1");
  await page.setViewportSize(window);
  const how = field(
    "How do you do that today? Tell it as you would to a new colleague."
  );
  await how.fill("Short and friendly");
  await how.press("Enter");
  const last = field("One last thing. When should Ada ask you first?");
  await expect(last).toBeVisible();
  await last.fill("When a date is asked for");
  await last.press("Enter");
  // It is made only once it is added.
  await press("Add to my Souls");
  await expect(
    main.getByText("I answer customer questions.").first()
  ).toBeVisible({ timeout: 30_000 });
  await expect(main.getByText("Hi, I’m Ada 👋").first()).toBeVisible();
  await page.emulateMedia({ reducedMotion: null });
  // It goes on in Ada's own chat, and what was said to make it is gone.
  await expect(page).toHaveURL(/chats\//u, { timeout: 30_000 });
  const message = field("Message Ada…");
  await expect(message).toBeVisible();
  await expect(main.getByText("Short and friendly")).toBeHidden();
  // Ada opens with its greeting and the box ready to type a first message.
  await expect(main.getByText("Hi, I’m Ada 👋")).toBeVisible();
  await expect(main.getByText("I answer customer questions.")).toBeVisible();
  await message.fill("Can you help with a subscription transfer?");
  await expect(message).toHaveText(
    "Can you help with a subscription transfer?"
  );
  await message.fill("");
  await expect(message).toHaveText("");
  // Behind its name: what it does, how it works, and the way to its own page.
  await press("About Ada");
  await expect(page.getByText("When a date is asked for").last()).toBeVisible();
  await page.getByRole("link", { name: "Open Ada’s page" }).click();
  await expect(page).toHaveURL(/souls\?item=tm_/u);
  // Its playbook is a whole one, written from those answers.
  await expect(main.getByText("Meanwhile answer the rest")).toBeVisible();
  // It is given work in its chat, by a press on it anywhere.
  await main.getByRole("button", { name: "Chat with Ada" }).click();
  await expect(page).toHaveURL(/chats\//u);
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
