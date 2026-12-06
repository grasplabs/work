import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { coreAnswers } from "./core-answers.ts";
import { test } from "./csp.ts";
import { apiOf, peopleIn } from "./people.ts";
import type { Person } from "./people.ts";
import { toastSaying } from "./said.ts";
import { goTo } from "./tabs-nav.ts";

// An independent workflow its builder publishes, runs, pauses and rolls
// back. Its definition is written into its draft as Grasp's chat writes
// it (here over the RPC, as a test sets up; people don't edit it by
// hand). The workflow opens on its page, whose Workshop opens its Steps:
// the Flow, drawn from the draft every builder shares, read only. Publish, in its
// bar, makes the draft the team's. A run opens on a page of its own. Its
// History rolls back to a version. Making one with Grasp's chat is
// workflow-drawn-decides.e2e.ts.

/** How long a read from core may take to show. */
const pageRead = { timeout: 15_000 };

/** A value's schema: an object of exactly `fields`, each required. */
const objectOf = (fields: Record<string, unknown>) => ({
  kind: "object",
  fields,
});

/** A definition answering `status`, its one step given `extra` keys. */
const definition = (
  status: string,
  extra: Record<string, unknown> = {}
): string =>
  JSON.stringify(
    {
      $schema: workflowSchemaUrl,
      args: objectOf({}),
      returns: objectOf({ status: { kind: "string" } }),
      result: { status },
      steps: [{ id: "finish", type: "wait", for: "1 second", ...extra }],
    },
    null,
    2
  );

/**
 * Creates a blank workflow of `person`'s, as the agent would for a
 * question (Build it, from a plan), and opens it on `page`: its ID and
 * name, once its page shows it. Making one from Make something asks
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

/**
 * Opens builder tool `name` of the workflow on `page` from the Workshop
 * on its page: Steps, Runs and tests, or Settings.
 */
const view = async (page: Page, name: string): Promise<void> => {
  await page.goto(new URL(page.url()).pathname);
  await page.getByRole("button", { name: `Open ${name}` }).click(pageRead);
};

/** Opens section `name` of the workflow's Settings on `page`. */
const section = async (page: Page, name: string): Promise<void> => {
  await view(page, "Settings");
  await goTo(page.getByRole("navigation", { name: "Settings sections" }), name);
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
  const live = toastSaying(page, / is live/u);
  // An earlier publish's toast gone first (it shows for a few seconds):
  // the one after this publish is then its own.
  await expect(live).toHaveCount(0, pageRead);
  await publishIn(page).click();
  const dialog = page.getByRole("dialog", { name: /^Publish /u });
  await core.answerTo(["drafts", "publish"], async () => {
    await dialog.getByRole("button", { name: "Publish", exact: true }).click();
  });
  // Then the dialog closes, and the page reads its data again before it
  // says it is live.
  await expect(dialog).toHaveCount(0, pageRead);
  await expect(live).toBeVisible(pageRead);
  // Nothing but a publish changes what is live: no Undo.
  await expect(live.getByRole("button", { name: "Undo" })).toHaveCount(0);
};

/** A workflow's version as History names it, `vN`. */
const versionLabel = /^v\d+/u;

test("a builder sees every declared branch of the checked definition, a test run marks only the tasks it reached, and they pause it and roll it back", async ({
  pageOf,
}) => {
  const { builder } = peopleIn("workflowDiagram");
  const page = await pageOf(builder);
  const core = coreAnswers(page);
  const { id, name } = await create(page, builder);

  await written(builder, id, routing());
  await view(page, "Steps");
  const diagram = page.getByRole("region", { name: "Diagram", exact: true });
  const route = diagram.getByRole("listitem", { name: "Route" });
  // Its ways, each a list in it, named on its line on the canvas.
  await expect(route.getByText("Yes", { exact: true })).toBeVisible();
  await expect(route.getByText("No", { exact: true })).toBeVisible();
  // Each step by its ID in words, where it has no title.
  for (const task of ["Greet ada", "Greet other", "Finished"]) {
    // Each step's card on the canvas, a button in its item.
    // oxlint-disable-next-line no-await-in-loop -- one task at a time
    await expect(
      diagram.getByRole("listitem", { name: task }).getByRole("button").first()
    ).toBeVisible();
  }

  await publish(page, core);

  // A run of the live version, started with Run in the bar.
  await page.getByRole("button", { name: "Run", exact: true }).click();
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
  // whoever started it, and in its Workshop each step its journal recorded
  // laid over its version's diagram, marking only the tasks it reached.
  await view(page, "Runs and tests");
  await page
    .getByRole("table", { name: "Runs" })
    .getByRole("row")
    .last()
    .getByRole("button")
    .first()
    .click();
  await expect(page).toHaveURL(/\/runs\/[^/?]+$/u, pageRead);
  await expect(
    page.getByRole("button", { name: "What it returned" })
  ).toBeVisible({ timeout: 30_000 });
  // Its steps speak the workflow's code: folded away until a builder asks.
  await page.getByRole("button", { name: "Open its steps" }).click();
  const ran = page.getByRole("region", {
    name: "What the run of version 1 did",
  });
  // Each task's own mark: `route` holds its branches' tasks, and their
  // marks, inside it.
  for (const task of ["route", "greetAda", "finished"]) {
    // oxlint-disable-next-line no-await-in-loop -- one task at a time
    await expect(ran.getByRole("listitem", { name: task })).toHaveAttribute(
      "data-state",
      "reached"
    );
  }
  await expect(
    ran
      .getByRole("listitem", { name: "greetAda" })
      .getByText("Done", { exact: true })
  ).toBeVisible();
  await expect(
    ran.getByRole("listitem", { name: "greetOther" })
  ).toHaveAttribute("data-state", "none");
  await page.goBack();

  // Paused once the person says so and the moment to take it back has
  // passed: it says so, and Resume runs it again.
  await page.getByRole("button", { name: "Pause", exact: true }).click();
  await page.getByRole("button", { name: "Pause it" }).click();
  await expect(page.getByText("Paused", { exact: true })).toBeAttached(
    pageRead
  );
  await page.getByRole("button", { name: "Resume" }).click();
  await expect(
    page.getByRole("button", { name: "Pause", exact: true })
  ).toBeVisible(pageRead);

  // Its History restores the first version as the draft, once the person
  // confirms, and publishing it makes that the team's again, as a new
  // version.
  await section(page, "History");
  const versions = page.getByRole("region", { name: "Versions" });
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
  await publish(page, core);
  // The new version listed first, as the team's: the version before it
  // said so too, until History read the list again.
  await expect(versions.getByRole("listitem")).toHaveCount(
    listed + 1,
    pageRead
  );
  await expect(
    versions.getByRole("listitem").first().getByText("Your team has this one")
  ).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name })).toBeAttached();
});
