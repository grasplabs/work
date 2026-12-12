// @vitest-environment happy-dom
import type { Goal } from "@grasp-os/shared/brain";
import type {
  BrainRecordInput,
  BrainRecordsAdded,
} from "@grasp-os/shared/brain-records";
import { workflowResourceIdSchema } from "@grasp-os/shared/ids";
import type { WorkflowSummary } from "@grasp-os/shared/workflows";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { Route as noteRoute } from "../routes/_shell.brain.$noteId.tsx";
import { buildBrain } from "./brain.ts";
import { GoalsEditor } from "./goals-editor.tsx";
import { testWorkspace } from "./test-workspace.ts";

// The board's goals as an admin changes them on the Vision page: a new
// goal, a goal worded again, and the workflows that serve one, each sent
// to core as the brain's records (goal-records.ts), against core faked at
// the session. Only admins are offered it, and core takes it from them
// alone (apps/core/test/brain-goals.test.ts).

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The page's own code, which its route's component brings in a file of its own
// (the router plugin's code splitting): fetched while this file loads, before
// any hook or test runs, so none of the time one is given goes to it, however
// busy the machine is.
await noteRoute.options.component?.preload?.();

let root: Root | undefined;

const goal: Goal = {
  id: "goal-close",
  versions: [
    {
      title: "Close the books in three days",
      howWeNotice: "",
      sourceId: "src-board",
      date: "2026-10-01",
    },
  ],
  workflows: [],
};

const tally: WorkflowSummary = {
  workflowId: workflowResourceIdSchema.parse("tally"),
  name: "tally",
  title: "Month-end tally",
  version: 1,
  owner: { userId: "me", name: "Ada" },
  lastRun: null,
  waiting: 0,
  failed: 0,
  handled: 0,
};

/** `goals` with `record` taken, as the brain reads a goal's records. */
const withRecord = (
  goals: readonly Goal[],
  record: BrainRecordInput
): Goal[] => {
  if (record.type === "goal") {
    const { title, howWeNotice, sourceId, date } = record;
    return [
      ...goals,
      {
        id: record.id,
        versions: [{ title, howWeNotice, sourceId, date }],
        workflows: [],
      },
    ];
  }
  if (record.type === "goalVersion") {
    const { title, howWeNotice, sourceId, date } = record;
    return goals.map((each) =>
      each.id === record.goalId
        ? {
            ...each,
            versions: [
              ...each.versions,
              { title, howWeNotice, sourceId, date },
            ],
          }
        : each
    );
  }
  if (record.type === "goalLink") {
    return goals.map((each) =>
      each.id === record.goalId
        ? {
            ...each,
            workflows: record.linked
              ? [...each.workflows, record.workflow]
              : each.workflows.filter((one) => one !== record.workflow),
          }
        : each
    );
  }
  return [...goals];
};

/** The editor on `goal`, the brain read again after each change: each batch of records core was sent. */
const shown = async (): Promise<BrainRecordInput[][]> => {
  const sent: BrainRecordInput[][] = [];
  let goals: Goal[] = [goal];
  const session = {
    brain: {
      // As core answers: how many it added, and how many it held already.
      addRecords: async (
        records: BrainRecordInput[]
      ): Promise<BrainRecordsAdded> => {
        sent.push(records);
        for (const record of records) {
          goals = withRecord(goals, record);
        }
        return await Promise.resolve({ added: records.length, unchanged: 0 });
      },
    },
    workflows: { overview: async () => await Promise.resolve([tally]) },
  };
  const core = {
    withSession: async <T,>(
      action: (given: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const page = createRootRoute({
    loader: () => goals,
    component: () => <GoalsEditor goals={page.useLoaderData()} />,
  });
  const router = createRouter({
    routeTree: page,
    history: createMemoryHistory(),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  return sent;
};

/** How many buttons say `words`. */
const buttonsSaying = (words: string): number =>
  [...document.querySelectorAll("button")].filter((each) =>
    each.textContent.includes(words)
  ).length;

/** Whether a dialog is open. */
const dialogOpen = (): boolean =>
  document.querySelector('[role="dialog"]') !== null;

/** The board goals as listed, each row's words. */
const rows = (): string[] =>
  [
    ...document.querySelectorAll(
      '[aria-label="Board goals"] [data-slot="item"]'
    ),
  ].map((each) => each.textContent);

/** Presses the button named, or saying, `name`, in `within`. */
const press = async (name: string, within: ParentNode = document) => {
  await act(async () => {
    [...within.querySelectorAll("button")]
      .find(
        (each) =>
          each.getAttribute("aria-label") === name ||
          each.textContent.trim().startsWith(name)
      )
      ?.click();
    await Promise.resolve();
  });
};

/** The open dialog. */
const dialog = (): Element => {
  const found = document.querySelector('[role="dialog"]');
  if (found === null) {
    throw new TypeError("No dialog open");
  }
  return found;
};

/** Types `value` into the open dialog's field labelled `label`. */
const fill = async (label: string, value: string): Promise<void> => {
  const named = [...dialog().querySelectorAll("label")].find(
    (each) => each.textContent.trim() === label
  );
  const field = document.querySelector(`[id="${named?.htmlFor ?? ""}"]`);
  if (!(
    field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
  )) {
    throw new TypeError(`No ${label} field`);
  }
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(
      Object.getPrototypeOf(field),
      "value"
    )?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

/** What each record sent says, without the IDs a record is given. */
const said = (records: BrainRecordInput[]) =>
  records.map((record) => {
    if (record.type === "goal" || record.type === "goalVersion") {
      return [record.type, record.title, record.howWeNotice];
    }
    if (record.type === "goalLink") {
      return [record.type, record.goalId, record.workflow, record.linked];
    }
    return [record.type, record.id];
  });

describe("the board's goals, as an admin changes them", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("adds a goal, words one again and links a workflow that serves it, each sent to core as the brain's records of the day, the goals then as core keeps them", async () => {
    vi.useFakeTimers({
      now: new Date("2026-11-27T10:00:00Z"),
      toFake: ["Date"],
    });
    const sent = await shown();

    await press("Add a goal");
    await fill("Goal", "Answer within a day");
    await fill("How we notice it", "Nobody waits.");
    await press("Save", dialog());
    const added = { open: dialogOpen(), rows: rows() };
    await press("Reword Close the books in three days");
    await fill("Goal", "Close the books in two days");
    await press("Save", dialog());
    const reworded = { open: dialogOpen(), rows: rows() };
    await press("Workflows of Close the books in two days");
    await act(async () => {
      dialog().querySelector<HTMLElement>('[role="checkbox"]')?.click();
      await Promise.resolve();
    });
    await press("Save", dialog());

    expect({
      sent: sent.map(said),
      added,
      reworded,
      linked: { open: dialogOpen(), rows: rows() },
    }).toStrictEqual({
      sent: [
        [
          ["source", "src-goals-2026-11-27"],
          ["goal", "Answer within a day", "Nobody waits."],
        ],
        [
          ["source", "src-goals-2026-11-27"],
          ["goalVersion", "Close the books in two days", ""],
        ],
        [["goalLink", goal.id, "tally", true]],
      ],
      added: {
        open: false,
        rows: [
          expect.stringContaining("Close the books in three days"),
          expect.stringContaining("Answer within a day"),
        ],
      },
      reworded: {
        open: false,
        rows: [
          expect.stringContaining("Close the books in two days"),
          expect.stringContaining("Answer within a day"),
        ],
      },
      linked: {
        open: false,
        rows: [
          expect.stringContaining("1 workflow serves it"),
          expect.not.stringContaining("serves it"),
        ],
      },
    });
  });
});

/** A note's page of the Brain for someone of `role`, as its route draws it. */
const notePageFor = async (
  role: "admin" | "user",
  noteId: string
): Promise<void> => {
  const workspace = testWorkspace();
  const top = createRootRoute({ component: Outlet });
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { userId: "me", role } }),
    component: Outlet,
  });
  // The brain as its layout read it.
  const brain = createRoute({
    getParentRoute: () => shell,
    path: "brain",
    loader: () => ({
      state: "ready" as const,
      data: { workspace, brain: buildBrain(workspace), syncs: [] },
    }),
    component: Outlet,
  });
  const placedAt = {
    id: "/$noteId",
    path: "$noteId",
    getParentRoute: () => brain,
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const placed = placedAt as Parameters<typeof noteRoute.update>[0];
  const note = noteRoute.update(placed);
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([brain.addChildren([note])]),
    ]),
    history: createMemoryHistory({
      initialEntries: [`/brain/${noteId}`],
    }),
    context: { core: {} },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
};

/** The Brain's Vision page for someone of `role`. */
const visionFor = async (role: "admin" | "user"): Promise<void> => {
  await notePageFor(role, "vision");
};

describe("the Brain's Vision page", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("offers the board's goals to change to the company's admins, and to nobody else", async () => {
    await visionFor("admin");
    const admin = {
      editor: document.body.textContent.includes("Board goals"),
      add: buttonsSaying("Add a goal"),
    };
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await visionFor("user");

    expect({
      admin,
      member: {
        heading: document.querySelector("h1")?.textContent,
        editor: document.body.textContent.includes("Board goals"),
        add: buttonsSaying("Add a goal"),
      },
    }).toStrictEqual({
      admin: { editor: true, add: 1 },
      member: { heading: "Vision page", editor: false, add: 0 },
    });
  });
});

describe("a tool's page in the Brain", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("lists the pieces of work it comes up in, and those that name it, in one row", async () => {
    await notePageFor("admin", "tool-excel");
    const tab = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Details"
    );
    await act(async () => {
      tab?.click();
      await Promise.resolve();
    });
    // The details as the side shows them: each row a heading and its names.
    const details = [
      ...(document.querySelector("h3")?.parentElement?.parentElement
        ?.children ?? []),
    ].map((row) => [
      row.querySelector("h3")?.textContent,
      row.lastElementChild?.textContent,
    ]);
    // Weekly management report is its own; Email triage names it from its own page.
    expect(details).toContainEqual([
      "Pieces of work",
      "Weekly management reportEmail triage",
    ]);
    expect(details.filter(([name]) => name === "Pieces of work")).toHaveLength(
      1
    );
  });
});
