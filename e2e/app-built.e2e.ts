import { expect } from "@playwright/test";

import { coreAnswers } from "./core-answers.ts";
import { test } from "./csp.ts";
import { appPlanned, appReady, modelScripts } from "./model-scripts.ts";
import { peopleIn } from "./people.ts";
import { toastSaying } from "./said.ts";
import { openSideChat } from "./side-chat.ts";

// An App, end to end, as a builder makes one: New app, what they
// want to get done, Grasp's plan, commented on and proposed again, Build
// it, and the chat building it (the stack's scripted model proposes a page
// the team opens, then reads the deployment's docs, writes the App's files
// and says it's ready, e2e/model-scripts.ts), the builder landing in the
// App to try it, then sharing it with someone and publishing it, its first
// version, which says it is live. Shared with someone, they open the App and add a contact on
// its page, which the App's data shows its builder.

/** A turn of the agent's, its model's calls and the tools they call. */
const agentTurn = { timeout: 30_000 };

/** A page's first build, or a read from core on a loaded stack. */
const built = { timeout: 20_000 };

/** How much of the end of their ID tells a person apart from a namesake (people-apart.ts). */
const namesakeIdEnd = 6;

// Never tried again, as the serial journeys aren't (playwright.config.ts):
// a flaky journey shows as itself, with the trace of the run that failed,
// and a failing one costs its part one attempt of its long wait, not three.
// Each action waits as long as a build or a read: one that never can
// fails as itself, not as the whole test's timeout.
test.use({ trace: "retain-on-failure", actionTimeout: built.timeout });
test.describe.configure({ retries: 0 });

test("a builder makes an App from what they want done, shares it with their team, and someone it is shared with adds a contact its data then shows", async ({
  pageOf,
}) => {
  // Its longest waits, one after another: three of the agent's turns and
  // the preview's first load (30 s each) and ten builds or reads (20 s
  // each): 320 s, before its clicks.
  test.setTimeout(330_000);
  const { builder, user } = peopleIn("appBuilt");
  const { opener } = modelScripts.buildsApp;
  const page = await pageOf(builder);
  const core = coreAnswers(page);

  // New app on the Apps page opens a dedicated chat for planning the App. Only Build it
  // creates the App and hands the conversation over to its workspace.
  await page.goto("/apps");
  await page.getByRole("link", { name: "New app", exact: true }).click();
  await expect(page).toHaveURL(/\/apps\/new$/u);
  const ask = page.getByRole("textbox", { name: "New app", exact: true });
  await ask.fill(opener);
  await ask.press("Enter");
  const plan = page.getByRole("region", {
    name: "Here's what Grasp will make",
  });
  await expect(plan.getByText(appPlanned)).toBeVisible(agentTurn);
  // The plan opens by itself, full size beside the chat, and again on
  // Review after Back.
  const canvas = page.getByRole("region", { name: "Plan", exact: true });
  await expect(
    canvas.getByText("The sales team", { exact: true })
  ).toBeVisible();
  await canvas.getByRole("button", { name: "Back", exact: true }).click();
  await expect(canvas).toHaveCount(0);
  await plan.getByRole("button", { name: "Review", exact: true }).click();
  // A comment on words picked in it: the agent proposes it again, and the
  // plan shows it.
  await canvas.getByText("Every contact, by name.").selectText();
  await canvas.getByText("Every contact, by name.").dispatchEvent("pointerup");
  const comment = page.getByRole("form", { name: "Comment on the plan" });
  await comment.getByRole("textbox").fill("Newest first instead.");
  await comment.getByRole("button", { name: "Send" }).click();
  await expect(canvas.getByText("Every contact, newest first.")).toBeVisible(
    agentTurn
  );
  // Build it lands on the App once core made it and started the chat's
  // turn (a read from core: on a loaded stack, past the 5 s an assertion
  // waits by default), its bar naming it, while the chat beside it builds
  // it. The calm "Setting up" between is not waited for here: the stack's
  // model builds the App in about a second, so it can be gone between two
  // of the assertion's looks. Its page test proves it
  // (app-workspace.test.tsx).
  await plan.last().getByRole("button", { name: "Build it" }).click(built);
  await expect(page).toHaveURL(/\/apps\/[^/?]+$/u, built);
  await expect(
    page.getByRole("heading", { level: 1, name: appPlanned })
  ).toBeAttached(built);
  const app = new URL(page.url()).pathname.split("/").at(-1) ?? "";

  // The chat read how an App is written, wrote it, and said so.
  const chat = await openSideChat(page);
  await expect(chat.getByText(appReady)).toBeVisible(agentTurn);
  const version = page.getByRole("group", { name: "App version" });
  // Nothing is live yet: Live is there, out of use.
  await expect(version.getByRole("button", { name: "Live" })).toBeDisabled(
    built
  );

  // The preview is the draft's page, on a store of its own.
  const preview = page.getByRole("region", { name: /, your version$/u });
  const frame = preview.frameLocator("iframe");
  // Its first load waits for core to build the draft, behind any update
  // ahead of it: as long as an agent's turn.
  await expect(frame.getByLabel("Contact's name")).toBeVisible(agentTurn);
  await frame.getByLabel("Contact's name").fill("Ada Lovelace");
  await frame.getByRole("button", { name: "Add contact" }).click();
  await expect(
    frame.getByRole("list", { name: "Contacts" }).getByRole("listitem")
  ).toHaveText(["Ada Lovelace"], built);

  // The chat never shares or publishes it: the builder does, each on its own:
  // Share gives it to whom they pick, Publish checks the draft and makes it
  // the first version. Everyone the stack signs in is called Person, and a builder
  // sees names, not emails: they are told apart by the ID each goes by.
  const userIdEnd = `ID …${user.userId.slice(-namesakeIdEnd)}`;
  // Beside the docked chat the bar is narrow: Share folds into Publish, as
  // who can open it.
  await page.getByRole("button", { name: "Publish", exact: true }).click(built);
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Who can open it" })
    .click();
  const sharing = page.getByRole("dialog", { name: `Share ${appPlanned}` });
  await sharing.getByRole("button", { name: "People & teams" }).click();
  // Found by typing it, as a long list draws only its first people.
  await sharing.getByLabel("Add people or teams").fill(userIdEnd);
  await page
    .getByRole("option", { name: "Person" })
    .filter({ hasText: userIdEnd })
    .click(built);
  // The list stays open for more picks; Escape closes it over the chip.
  await page.keyboard.press("Escape");
  await sharing.getByRole("button", { name: "Add", exact: true }).click();
  // The share held: Share lists them, its one Person.
  await expect(
    sharing
      .getByRole("list", { name: "Shared with" })
      .getByRole("listitem")
      .filter({ hasText: "Person" })
  ).toHaveCount(1, built);
  await sharing.getByRole("button", { name: "Close", exact: true }).click();
  await expect(sharing).toHaveCount(0);
  // The bar folds as the chat takes its width again, Publish an icon of
  // the same name: pressed once the bar has settled.
  const publishing = page.getByRole("dialog", {
    name: `Publish ${appPlanned}`,
  });
  const openPublishing = async (): Promise<void> => {
    await expect(async () => {
      if ((await publishing.count()) === 0) {
        await page
          .getByRole("button", { name: "Publish", exact: true })
          .filter({ visible: true })
          .click({ timeout: 2000 });
      }
      await expect(publishing).toBeVisible({ timeout: 2000 });
    }).toPass(built);
  };
  // Publish checks the draft and makes it the first version.
  await openPublishing();
  await core.answerTo(["drafts", "publish"], async () => {
    await publishing
      .getByRole("button", { name: "Publish", exact: true })
      .click(built);
  });
  // Then the page reads its data again, and says it is live.
  await expect(toastSaying(page, `${appPlanned} is live`)).toBeVisible(built);

  await expect(version.getByRole("button", { name: "Draft" })).toHaveAttribute(
    "aria-pressed",
    "true",
    built
  );

  // They use the live App: none of the preview's contacts, then theirs.
  const used = await pageOf(user);
  await used.goto(`/apps/${app}`);
  await expect(
    used.getByRole("heading", { level: 1, name: appPlanned })
  ).toBeVisible(built);
  const appPage = used.frameLocator('iframe[title="App"]');
  const contacts = appPage
    .getByRole("list", { name: "Contacts" })
    .getByRole("listitem");
  await expect(appPage.getByLabel("Contact's name")).toBeVisible(built);
  await expect(contacts).toHaveCount(0);
  await appPage.getByLabel("Contact's name").fill("Grace Hopper");
  await appPage.getByRole("button", { name: "Add contact" }).click();
  await expect(contacts).toHaveText(["Grace Hopper"], built);

  // Shared, with nothing changed since, the workspace is still its
  // builder's version: its Data shows the preview's test data, the
  // contact they added there, a row of its table's grid.
  await page
    .getByRole("group", { name: "Views" })
    .getByRole("button", { name: "Data" })
    .click();
  await expect(
    page.getByRole("rowheader", { name: "Ada Lovelace" })
  ).toBeVisible(built);
  // What the team sees is one step away: its real records, the contact
  // the person it is shared with added, and none of the preview's.
  await version.getByRole("button", { name: "Live" }).click();
  await expect(
    page.getByRole("rowheader", { name: "Grace Hopper" })
  ).toBeVisible(built);
  await expect(
    page.getByRole("rowheader", { name: "Ada Lovelace" })
  ).toHaveCount(0);
});
