import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { coreAnswers } from "./core-answers.ts";
import { test } from "./csp.ts";
import { apiOf, peopleIn } from "./people.ts";
import type { Person } from "./people.ts";
import { toastSaying } from "./said.ts";
import { dockedChat } from "./side-chat.ts";

// An independent workflow its builder publishes, runs, pauses and rolls
// back. Its definition is written into its draft as Grasp's chat writes
// it (here over the RPC, as a test sets up; people don't edit it by
// hand). The workflow opens on its canvas, drawn from the draft every
// builder shares, with Run on the canvas's bar and Runs and Settings
// in the workspace bar. Publish, in its bar, makes the draft the
// team's. A run opens on a page of its own. Its Settings pause it; its
// History, a row of Settings, rolls back to a version. Making one with Grasp's chat
// is workflow-drawn-decides.e2e.ts.

/** How long a read from core may take to show. */
const pageRead = { timeout: 15_000 };

/** A value's schema: an object of exactly `fields`, each required. */
const objectOf = (fields: Record<string, unknown>) => ({
  kind: "object",
  fields,
});

/** A definition answering `status`, with one step. */
const definition = (status: string): string =>
  JSON.stringify(
    {
      $schema: workflowSchemaUrl,
      args: objectOf({}),
      returns: objectOf({ status: { kind: "string" } }),
      result: { status },
      steps: [{ id: "finish", type: "wait", for: "1 second" }],
    },
    null,
    2
  );

/**
 * Creates a blank workflow of `person`'s, as the agent would for a
 * question (Build it, from a plan), and opens it on `page`: its ID and
 * name, once its page shows it. Making one from Chat asks
 * Grasp first (workflow-drawn-decides.e2e.ts).
 */
const create = async (
  page: Page,
  person: Person
): Promise<{ id: string; name: string }> => {
  const { core, api } = apiOf(person);
  try {
    const name = `runs-${crypto.randomUUID().slice(0, 8)}`;
    const { id } = await api.workflowResources.create(name);
    await page.goto(`/workflows/${id}`);
    await expect(page.getByRole("heading", { level: 1, name })).toBeAttached(
      pageRead
    );
    return { id, name };
  } finally {
    core[Symbol.dispose]();
  }
};

/**
 * Writes `text` into workflow `id`'s draft as `person`, over the revision
 * it is at, as Grasp's chat writes a definition; the page following the
 * draft draws it.
 */
const written = async (
  person: Person,
  id: string,
  text: string
): Promise<void> => {
  const { core, api } = apiOf(person);
  try {
    const { revision } = await api.workflowResources.draft(id);
    const saved = await api.workflowResources.edit(id, {
      revision,
      source: text,
    });
    if (saved.problems.length > 0) {
      throw new Error(
        `The definition doesn't pass: ${saved.problems[0]?.message ?? ""}`
      );
    }
  } finally {
    core[Symbol.dispose]();
  }
};

/** Shows its runs or Settings from the workflow's workspace bar. */
const open = async (page: Page, name: "Runs" | "Settings"): Promise<void> => {
  await page.getByRole("button", { name, exact: true }).click(pageRead);
};

/** A step that waits a second, as `id`. */
const pause = (id: string) => ({ id, type: "wait", for: "1 second" });

/** Routing by who: an `if` whose branches join at `finished`. */
const routing = (): string =>
  JSON.stringify(
    {
      $schema: workflowSchemaUrl,
      args: objectOf({ who: { kind: "string" } }),
      returns: objectOf({ status: { kind: "string" } }),
      result: {
        status: { $expr: 'args.who === "Ada" ? "ada" : "other"' },
      },
      steps: [
        {
          id: "route",
          type: "if",
          condition: { $expr: 'args.who === "Ada"' },
          // oxlint-disable-next-line unicorn/no-thenable -- the if step's list
          then: [pause("greetAda")],
          else: [pause("greetOther")],
        },
        pause("finished"),
      ],
    },
    null,
    2
  );

/** The bar's Publish on `page`: the wide bar's, or the narrow one's icon. */
const publishIn = (page: Page) =>
  page
    .getByRole("button", { name: "Publish", exact: true })
    .filter({ visible: true });

/**
 * Publishes the draft on `page` to the team, from its bar's Publish, once
 * core answered the publish (`core`, the page's, from before it opened).
 */
const publish = async (
  page: Page,
  core: ReturnType<typeof coreAnswers>
): Promise<void> => {
  const published = toastSaying(page, / is published/u);
  // An earlier publish's toast gone first (it shows for a few seconds):
  // the one after this publish is then its own.
  await expect(published).toHaveCount(0, pageRead);
  await dockedChat(page);
  await publishIn(page).click(pageRead);
  const dialog = page.getByRole("dialog", { name: /^Publish /u });
  await core.answerTo(["drafts", "publish"], async () => {
    // "Publish changes" once a version is live.
    await dialog
      .getByRole("button", { name: /^Publish(?: changes)?$/u })
      .click();
  });
  // Then it closes, and the page reads its data again before it
  // confirms publication.
  await expect(dialog).toHaveCount(0, pageRead);
  await expect(published).toBeVisible(pageRead);
  // Nothing but a publish changes what is live: no Undo.
  await expect(published.getByRole("button", { name: "Undo" })).toHaveCount(0);
};

/** A workflow's version as History names it, `YY.MM.N`. */
const versionLabel = /^\d+\.\d+\.\d+/u;

test("a builder sees every declared branch of the checked definition, a test run marks only the tasks it reached, and they pause it and roll it back", async ({
  pageOf,
}) => {
  const { builder } = peopleIn("workflowDiagram");
  const page = await pageOf(builder);
  const core = coreAnswers(page);
  const { id, name } = await create(page, builder);

  // Its canvas, where it opens, follows the draft as it is written.
  await written(builder, id, routing());
  const diagram = page.getByRole("region", { name: "Diagram", exact: true });
  const route = diagram.getByRole("listitem", { name: "Route" });
  // Each caption appears on the stage header and the branch line.
  // Route owns the named lists, one for each branch.
  await expect(diagram.getByText("Yes", { exact: true }).first()).toBeVisible();
  await expect(diagram.getByText("No", { exact: true }).first()).toBeVisible();
  const yes = route.getByRole("list", { name: "Yes", exact: true });
  const no = route.getByRole("list", { name: "No", exact: true });
  await expect(yes.getByRole("button", { name: /^Greet ada/u })).toBeVisible();
  await expect(no.getByRole("button", { name: /^Greet other/u })).toBeVisible();
  await expect(
    diagram.getByRole("button", { name: /^Finished/u })
  ).toBeVisible();

  await publish(page, core);

  // A run of the live version, started from the menu beside Test.
  await page.getByRole("button", { name: "More run options" }).click();
  await page.getByRole("menuitem", { name: /^Run live version/u }).click();
  const start = page.getByRole("dialog", { name: "Start a run" });
  await start.getByLabel("who").fill("Ada");
  await start.getByRole("button", { name: "Start the run" }).click();
  await expect(
    start.getByText("The run started. It is listed with the workflow's runs.")
  ).toBeVisible(pageRead);
  await start.getByRole("button", { name: "Close" }).first().click();
  await expect(start).toHaveCount(0);

  // A second version, published as the first was.
  await written(builder, id, definition("done"));
  await page.reload();
  await publish(page, core);

  // Runs: the run of version 1, on its own page, with what it returned to
  // whoever started it, and each step its journal recorded laid over its
  // version's diagram, marking only the tasks it reached.
  await open(page, "Runs");
  await page
    .getByRole("table", { name: "Runs" })
    .getByRole("row")
    .last()
    .getByRole("button")
    .first()
    .click();
  await expect(page).toHaveURL(/\/runs\/[^/?]+$/u, pageRead);
  await expect(
    page.getByRole("heading", { name: "What it returned" })
  ).toBeVisible({ timeout: 30_000 });
  // The run lists the steps it took. A builder can expand the whole diagram.
  await page
    .getByRole("button", { name: "Show the paths it could take" })
    .click();
  // Its version by the label it went live with, as everywhere.
  const ran = page.getByRole("region", {
    name: /^What the run of version \d+\.\d+\.1 did$/u,
  });
  // Each task's own mark, by its name on the canvas: Route holds its
  // branches' tasks, and their marks, inside it.
  for (const task of ["Route", "Greet ada", "Finished"]) {
    // oxlint-disable-next-line no-await-in-loop -- one task at a time
    await expect(
      ran.getByRole("listitem", { name: task, exact: true })
    ).toHaveAttribute("data-state", "reached");
  }
  await expect(
    ran
      .getByRole("listitem", { name: "Greet ada", exact: true })
      .getByText("Done", { exact: true })
  ).toBeVisible();
  await expect(
    ran.getByRole("listitem", { name: "Greet other", exact: true })
  ).toHaveAttribute("data-state", "none");
  await page.goBack();

  // Paused from its Settings once the person says so: it says so, in the
  // page's bar and in Settings' Status, and Resume runs it again.
  await open(page, "Settings");
  await page
    .getByRole("button", { name: "Pause", exact: true })
    .click(pageRead);
  await page.getByRole("button", { name: "Pause it" }).click();
  await expect(
    page.getByRole("link", { name: "Paused", exact: true })
  ).toBeVisible(pageRead);
  await expect(
    page
      .locator('[data-slot="field"]')
      .filter({ has: page.getByText("Status", { exact: true }) })
      .getByText("Paused", { exact: true })
  ).toBeVisible();
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(
    page.getByRole("button", { name: "Pause", exact: true })
  ).toBeVisible(pageRead);

  // Its History, a row of Settings that opens in a dialog, restores the
  // first version as the draft, once the person confirms, and publishing
  // it makes that the team's again, as a new version.
  const history = page.getByRole("button", { name: /^History: /u });
  await history.click(pageRead);
  const versions = page
    .getByRole("dialog", { name: "History" })
    .getByRole("region", { name: "Versions" });
  const first = versions.getByRole("listitem").last();
  const named = await first.textContent();
  const label = versionLabel.exec(named ?? "")?.[0];
  await versions.getByRole("button", { name: `Actions for ${label}` }).click();
  await page.getByRole("menuitem", { name: "Restore", exact: true }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: "Restore", exact: true })
    .click();
  const listed = await versions.getByRole("listitem").count();
  // The dialog closed, the bar's Publish is the page's again.
  await page.keyboard.press("Escape");
  await publish(page, core);
  await history.click(pageRead);
  // The new version listed first, as the one that runs.
  await expect(versions.getByRole("listitem")).toHaveCount(
    listed + 1,
    pageRead
  );
  await expect(
    versions.getByRole("listitem").first().getByText("Live", { exact: true })
  ).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name })).toBeAttached();
});
