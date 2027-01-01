import { workflowSchemaUrl } from "@grasp-os/workflow-schema/format";
import { expect } from "@playwright/test";
import type { Page } from "@playwright/test";

import { askedRound } from "./asked-styles.ts";
import { test } from "./csp.ts";
import { apiOf, peopleIn } from "./people.ts";
import { dockedChat } from "./side-chat.ts";

// A workflow's steps on its canvas, where its page opens, as its people
// read them: its builder sees the draft, with a change not yet live;
// someone it is shared with to use sees the live version, never the
// draft, with their runs beside it. A
// step's recovery steps stand in their own list, "When it fails", inside
// the step that tries. And the steps are read from the keyboard alone:
// one tab stop, the arrow keys to the next step down, Enter to open it in
// its panel, read only, Escape to close it. Its builder moves a step in its
// own list with the mouse, past others, and nowhere else.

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
  // Nor does a letter typed in a step's panel style every step anew.
  expect(await askedRound(page, '[aria-label="Diagram"] li')).toStrictEqual({
    found: true,
    round: [],
  });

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

test("a builder tries the example and sees each way a draft test can go, and only the steps it took", async ({
  pageOf,
}) => {
  const page = await pageOf(peopleIn("workflowCanvas").builder);
  await page.goto("/workflows");
  await page
    .getByRole("link", { name: "New workflow", exact: true })
    .click(pageRead);
  await page.getByRole("button", { name: "Try an example" }).click(pageRead);
  await page.getByRole("button", { name: "Test", exact: true }).click(pageRead);
  // Filled in with examples: only what matters to this test is typed.
  const testing = page.getByRole("dialog");
  const input = testing.getByRole("button", { name: /^What it starts with/u });
  await input.click(pageRead);
  await testing
    .getByLabel("Message", { exact: true })
    .fill("Please help today.");
  const approval = page.getByRole("listitem", {
    name: "Ask for approval",
    exact: true,
  });
  const shows = async (outcome: string, simulated: string) => {
    await expect(testing.getByRole("heading", { name: outcome })).toBeVisible(
      pageRead
    );
    await expect(
      testing.getByRole("list", { name: "What was simulated" })
    ).toContainText(simulated);
  };
  const change = testing.getByRole("button", { name: "Change example" });
  // It runs at a press: its answers are one line, which claims no approval
  // before a test reaches it.
  const answers = testing.getByRole("button", {
    name: /^Sample answers/u,
  });
  await expect(answers).toContainText("Urgent: Yes");
  await expect(answers).not.toContainText("Approved");
  await testing.getByRole("button", { name: "Run test" }).click(pageRead);
  await shows("The draft ran to its end", "Approved");
  await expect(approval).toContainText("Done");
  // A decline is an answer. Only a missed deadline needs attention.
  await testing.getByRole("button", { name: "Try a decline" }).click(pageRead);
  await shows("The draft ran to its end", "Declined");
  await expect(
    page.getByRole("listitem", { name: "Finish without a reply", exact: true })
  ).toContainText("Done");
  await testing.getByRole("button", { name: "Try no answer" }).click(pageRead);
  await shows("The draft stopped this run", "No answer in time");
  await expect(testing.getByText("It stopped at No answer")).toBeVisible(
    pageRead
  );
  await expect(testing.getByText("What it would return")).toHaveCount(0);
  await testing.getByRole("button", { name: "Try Urgent: No" }).click(pageRead);
  await shows("The draft ran to its end", "Urgent: No");
  await expect(approval).toContainText("Skipped");
  // Each simulated answer leads back to itself, with what was typed kept.
  await testing
    .getByRole("button", { name: "Change Review the request" })
    .click(pageRead);
  await testing
    .getByLabel("Reply", { exact: true })
    .fill("We will reply tomorrow.");
  await testing.getByRole("button", { name: "Run test" }).click(pageRead);
  await shows("The draft ran to its end", "Urgent: No");
  await expect(
    testing.getByText("We will reply tomorrow.", { exact: true })
  ).toBeVisible(pageRead);
  await expect(approval).toContainText("Skipped");
  await change.click(pageRead);
  await input.click(pageRead);
  await expect(testing.getByLabel("Message", { exact: true })).toHaveValue(
    "Please help today."
  );
});

/**
 * Waits until the page has opened: its chat docks beside the canvas and its
 * bar opens over it, and the canvas moves its steps with both. A step that
 * moves while Playwright goes to it has Playwright scroll the canvas on its
 * next try, which the canvas takes back a frame later: the mouse then
 * stands on the step below, or on none.
 */
const opened = async (page: Page): Promise<void> => {
  await dockedChat(page);
  await expect
    .poll(
      async () =>
        await page.evaluate(
          () =>
            document
              .getAnimations()
              .filter(
                ({ effect, playState }) =>
                  playState === "running" &&
                  effect?.getComputedTiming().iterations !== Infinity
              ).length
        ),
      pageRead
    )
    .toBe(0);
};

/** The middle of `card` on the page. */
const middleOf = async (
  card: ReturnType<ReturnType<typeof canvasOf>["step"]>
): Promise<{ x: number; y: number }> => {
  const box = await card.boundingBox();
  if (box === null) {
    throw new Error("The step isn't drawn");
  }
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
};

test("a builder drags a step past others to its new place, and one dropped on another list stays where it is", async ({
  pageOf,
}) => {
  const { builder } = peopleIn("workflowCanvas");
  const { core, api } = apiOf(builder);
  try {
    const { id } = await api.workflowResources.create(
      `drag-${crypto.randomUUID().slice(0, 8)}`
    );
    const { revision } = await api.workflowResources.draft(id);
    await api.workflowResources.edit(id, {
      revision,
      source: JSON.stringify({
        $schema: workflowSchemaUrl,
        args: { kind: "object", fields: {} },
        steps: [
          pause("read", "Read it"),
          pause("check", "Check it"),
          pause("file", "File it"),
          {
            id: "send",
            title: "Send it",
            type: "try",
            try: [pause("post", "Post it")],
            catch: { do: [] },
          },
        ],
      }),
    });
    /** Its own steps, in the order the draft has them. */
    const order = async (): Promise<string[]> => {
      const { source } = await api.workflowResources.draft(id);
      return [...source.matchAll(/"id":\s*"(?<step>\w+)"/gu)].map(
        ({ groups }) => groups?.step ?? ""
      );
    };
    const page = await pageOf(builder);
    await page.goto(`/workflows/${id}`);
    const { diagram, step } = canvasOf(page);
    const undo = page.getByRole("button", { name: "Undo", exact: true });
    // Its steps move by hand once their menus are there.
    await expect(
      diagram.getByRole("button", { name: "More for Read it", exact: true })
    ).toBeAttached(pageRead);
    await opened(page);
    /** Carries a step with the mouse over each of `past`, and lets go on the last. */
    const drag = async (from: string, ...past: string[]): Promise<void> => {
      await step(from).hover();
      await page.mouse.down();
      for (const title of past) {
        // oxlint-disable-next-line no-await-in-loop -- one step after another, as a hand goes
        const { x, y } = await middleOf(step(title));
        // oxlint-disable-next-line no-await-in-loop -- see above
        await page.mouse.move(x, y, { steps: 8 });
      }
      await page.mouse.up();
    };

    await drag("File it", "Check it", "Read it");
    await expect
      .poll(order, pageRead)
      .toStrictEqual(["file", "read", "check", "send", "post"]);
    // Saved, and free to change again.
    await expect(undo).toBeEnabled(pageRead);

    // Another list never takes it. The move after it is the only one saved.
    await drag("Read it", "Post it");
    await drag("Read it", "Check it");
    await expect
      .poll(order, pageRead)
      .toStrictEqual(["file", "check", "read", "send", "post"]);

    await undo.click();
    await expect
      .poll(order, pageRead)
      .toStrictEqual(["file", "read", "check", "send", "post"]);
  } finally {
    core[Symbol.dispose]();
  }
});
