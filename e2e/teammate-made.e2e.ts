import { expect } from "@playwright/test";

import { test } from "./csp.ts";
import { maySend, ownMailbox } from "./home-mail.ts";
import { peopleIn } from "./people.ts";

// A teammate from the first visit to a finished reply: made, given a
// pasted message, its draft checked, copied as it is on screen, finished
// and opened again, on Home and on a phone as well. Copied is what the
// browser put on the clipboard, and a link to a customer's reply never
// shows another's. With a mailbox to send from, a reply goes out from
// there, and comes back as it was with an undo.

test.use({ trace: "retain-on-failure" });
test("an owner makes a teammate, gives it a message and checks, copies, finishes and sends its reply", async ({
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

  // Nobody yet but Stephen, and one still to be made beside him.
  await page.goto("/teammates");
  const line = main.getByRole("list", { name: "My Souls" });
  await line.getByRole("link", { name: "New Soul", exact: true }).click();
  // Only a name, and three answers: picked, or in their own words. How the
  // Soul comes into being is a film, which this run's machine draws too slowly.
  await page.emulateMedia({ reducedMotion: "reduce" });
  await field("What shall we call your new Soul?").fill("Ada");
  await page.keyboard.press("Enter");
  await press("Answers customer questions");
  await press("Short and friendly");
  const last = field("One last thing. When should Ada ask you first?");
  await expect(last).toBeEditable();
  await last.fill("When a date is asked for");
  await last.press("Enter");
  await expect(
    main.getByText("Hi, I’m Ada. I answer customer questions.").first()
  ).toBeVisible({ timeout: 30_000 });
  await page.emulateMedia({ reducedMotion: null });
  await main.getByRole("link", { name: "See what Ada can do" }).click();
  await expect(page).toHaveURL(/teammates\?item=tm_/u);
  await expect(main.getByText("When a date is asked for")).toBeVisible();
  await main.getByRole("link", { name: "Give Ada one" }).click();
  await expect(
    main.getByRole("heading", { name: "What’s the first one?" })
  ).toBeVisible();
  const ada = page.url();
  const box = page.getByRole("textbox", { name: /^Paste their message/u });

  // A pasted message says itself whom it is from and what it is about.
  await box.fill(
    "From: buyer@example.com\nSubject: Subscription transfer\n\nCan we move it?"
  );
  await expect(field("To")).toHaveValue("buyer@example.com");
  await expect(field("Subject")).toHaveValue("Subscription transfer");
  // What was begun stands there still after a look elsewhere in Grasp.
  await main.getByRole("link", { name: "Back to Ada" }).click();
  await main.getByRole("link", { name: "Back to Souls" }).click();
  await main.getByRole("tab", { name: "Company" }).click();
  await expect(main.getByRole("heading", { name: "All Souls" })).toBeVisible();
  await main.getByRole("link", { name: "Ada" }).click();
  await main.getByRole("link", { name: "Give Ada one" }).click();
  await expect(field("To")).toHaveValue("buyer@example.com");
  await box.press("Enter");
  await expect(field("The reply")).toHaveValue(reply, { timeout: 30_000 });

  // Home has the same draft, by its customer and subject. What is written
  // in it there is what is copied.
  await expect(
    main.getByRole("status").getByText("Ready to check: Subscription transfer")
  ).toBeAttached();
  // The link to it, for when its customer is gone.
  await page.goto("/teammates");
  await expect(
    line.getByRole("link", { name: "Ada, 1 ready for you" })
  ).toBeVisible();
  const row = main.getByRole("link", {
    name: "Subscription transfer",
    exact: true,
  });
  await expect(row).toBeVisible();
  const theirs = await row.evaluate((link: HTMLAnchorElement) => link.href);
  await page.goto("/inbox");
  await main.getByRole("link", { name: "Subscription transfer" }).click();
  await expect(page).toHaveURL(/inbox\?item=/u);
  const onHome = page.url();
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
  await expect(
    main.getByText(
      "You copied an edited version. The final wording isn’t saved."
    )
  ).toBeVisible();
  await press("Undo");
  await expect(field("The reply")).toHaveValue(reply);

  // Written again with what should change, then not used after all.
  await press("Redraft");
  await field("What should change?").fill("Shorter");
  await field("What should change?").press("Enter");
  // Taken: it may be written again before anybody could read that it is.
  await expect(field("What should change?")).toBeHidden();
  await expect(field("The reply")).toHaveValue(reply, { timeout: 30_000 });
  await press("Dismiss");
  await expect(main.getByText("Dismissed", { exact: true })).toBeVisible();
  await page.goto("/teammates");
  await expect(
    line.getByRole("link", { name: "Ada, Answer Writer" })
  ).toBeVisible();
  // Where the window is too low for the whole page, it scrolls.
  await page.setViewportSize({ width: 390, height: 400 });
  const hers = main.getByRole("heading", { name: "Ada", exact: true });
  await hers.scrollIntoViewIfNeeded();
  await expect(hers).toBeInViewport({ ratio: 1 });

  // The customer's data goes: a link to their reply says so, and shows no one else's.
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.goto(ada);
  await box.fill(
    "From: other@example.com\nSubject: Another customer\n\nWhich plans are there?"
  );
  await box.press("Enter");
  await expect(field("The reply")).toHaveValue(reply, { timeout: 30_000 });
  // It names itself in the address, for a bookmark to find it again.
  await expect(page).toHaveURL(/draft=tmdraft_/u);
  // The link Home had to the first says it is gone, and lights no one else's.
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
  await ownMailbox(member, `${member.userId}@acme.test`);
  await maySend(member);
  await page.goto(ada);
  await expect(field("Subject")).toHaveValue("Another customer");
  await field("The reply").fill(own);
  await press("Send");
  await expect(
    main.getByText("Sending to other@example.com").first()
  ).toBeVisible();
  await expect(field("The reply")).toBeHidden();
  await press("Undo");
  await expect(field("The reply")).toHaveValue(own);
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
