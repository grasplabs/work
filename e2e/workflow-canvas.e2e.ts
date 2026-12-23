import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { test } from "./csp.ts";
import { apiOf, peopleIn } from "./people.ts";

// A workflow's steps on its canvas, where its page opens, as its people
// read them: its builder sees the draft, with a change not yet live;
// someone it is shared with to use sees the live version, never the
// draft, with their runs beside it. A
// step's recovery steps stand in their own list, "When it fails", inside
// the step that tries. And the steps are read from the keyboard alone:
// one tab stop, the arrow keys to the next step down, Enter to open it in
// its panel, read only, Escape to close it.

/** How long a read from core may take to show. */
const pageRead = { timeout: 15_000 };

/** A step that waits a second, named `title`. */
const pause = (id: string, title: string) => ({
  id,
  title,
  type: "wait",
  for: "1 second",
});

/** Sends the invoice, and tells finance when that fails; then files it, and, in the draft, says thanks. */
const definition = (draft: boolean): string =>
  JSON.stringify({
    $schema: workflowSchemaUrl,
    args: { kind: "object", fields: {} },
    returns: { kind: "object", fields: { status: { kind: "string" } } },
    result: { status: "sent" },
    steps: [
      pause("fetch", "Fetch the invoice"),
      {
        id: "send",
        title: "Send the invoice",
        type: "try",
        try: [pause("post", "Post it")],
        catch: { do: [pause("tell", "Tell finance")] },
      },
      pause("file", "File it"),
      ...(draft ? [pause("thanks", "Say thanks")] : []),
    ],
  });

/**
 * A workflow of `builder`'s whose live version files the invoice, and
 * whose draft says thanks after that too, shared with `reader` to use.
 */
const madeAndShared = async (
  builder: Parameters<typeof apiOf>[0],
  reader: string
): Promise<string> => {
  const { core, api } = apiOf(builder);
  try {
    const name = `canvas-${crypto.randomUUID().slice(0, 8)}`;
    const { id } = await api.workflowResources.create(name);
    const blank = await api.workflowResources.draft(id);
    const live = await api.workflowResources.edit(id, {
      revision: blank.revision,
      source: definition(false),
    });
    await api.drafts.publish({ kind: "workflow", id }, live.revision);
    const { revision } = await api.workflowResources.draft(id);
    await api.workflowResources.edit(id, {
      revision,
      source: definition(true),
    });
    await api.workflowResources.members.add(id, {
      type: "person",
      id: reader,
      role: "user",
    });
    return id;
  } finally {
    core[Symbol.dispose]();
  }
};

/** The canvas on `page`, and the card of each step on it by its title. */
const canvasOf = (page: Page) => {
  const diagram = page.getByRole("region", { name: "Diagram", exact: true });
  return {
    diagram,
    step: (title: string) =>
      diagram
        .getByRole("listitem", { name: title, exact: true })
        .getByRole("button", { name: new RegExp(`^${title}`, "u") })
        .first(),
  };
};

test("a builder sees the draft and someone who uses it the live version, recovery steps in their own list, and a step is reached and opened from the keyboard", async ({
  pageOf,
}) => {
  const { builder, reader } = peopleIn("workflowCanvas");
  const workflow = await madeAndShared(builder, reader.userId);

  // Its builder: the draft, thanks included.
  const page = await pageOf(builder);
  await page.goto(`/workflows/${workflow}`);
  const built = canvasOf(page);
  await expect(built.step("Say thanks")).toBeVisible(pageRead);
  const tries = built.diagram.getByRole("listitem", {
    name: "Send the invoice",
    exact: true,
  });
  await expect(
    tries
      .getByRole("list", { name: "When it fails", exact: true })
      .getByRole("listitem", { name: "Tell finance", exact: true })
  ).toBeAttached();
  await expect(built.step("Tell finance")).toBeVisible();

  // From a step's menu on the canvas, its builder deletes it with the mouse.
  await built.step("Say thanks").hover();
  await built.diagram
    .getByRole("button", { name: "More for Say thanks", exact: true })
    .click();
  await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
  await expect(
    built.diagram.getByRole("listitem", { name: "Say thanks", exact: true })
  ).toHaveCount(0, pageRead);

  // Someone who uses it: the page opens on what is live, their runs beside it.
  const other = await pageOf(reader);
  await other.goto(`/workflows/${workflow}`);
  const used = canvasOf(other);
  await expect(used.step("File it")).toBeVisible(pageRead);
  const theirRuns = other.getByRole("complementary", { name: "Runs" });
  await expect(
    theirRuns.getByText("You haven't run it yet", { exact: true })
  ).toBeVisible();
  await expect(
    theirRuns.getByText("Only your own runs show here.", { exact: true })
  ).toBeVisible();
  await expect(
    used.diagram.getByRole("listitem", { name: "Say thanks" })
  ).toHaveCount(0);

  // From the keyboard: the first step takes focus, the arrow down goes to
  // the next step under it, and Enter opens it.
  await used.step("Fetch the invoice").focus();
  await other.keyboard.press("ArrowDown");
  await expect(used.step("Send the invoice")).toBeFocused();
  await other.keyboard.press("Enter");
  const panel = other.getByLabel("Step", { exact: true });
  await expect(panel.getByText("Send the invoice").first()).toBeVisible();
  await expect(panel.getByText("What it does")).toBeVisible();
  await expect(panel.getByText("Tell finance")).toBeVisible();
  await expect(panel.getByText("Read only")).toBeVisible();
  // Escape closes it, and the keys are back on the step.
  await other.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);
  await expect(used.step("Send the invoice")).toBeFocused();
});
