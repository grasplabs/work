// @vitest-environment happy-dom
import { runIdSchema, workflowResourceIdSchema } from "@grasp-os/shared/ids";
import type {
  ListedRun,
  RunActivity,
  RunFilter,
  RunsPage,
} from "@grasp-os/shared/workflows";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { Route } from "../routes/_shell.workflows.runs.tsx";

// Workflows › Runs through its route, against core's workflows faked at
// the session: the status chosen in the bar goes into the address, the
// runs are read again for it, and a filter nothing matches says so; a day
// pressed on the week's chart, a workflow pressed under it and words in
// the search narrow the runs listed, each a chip, until Clear all. Core
// filters the runs by status (apps/core/test/workflow-overview.test.ts);
// what the address may hold is page-search.test.ts.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const running: ListedRun = {
  id: runIdSchema.parse("run-1"),
  workflowId: workflowResourceIdSchema.parse("invoices"),
  name: "invoices",
  version: 1,
  startedBy: { type: "person", userId: "me" },
  status: "running",
  createdAt: "2026-12-05T09:00:00.000Z",
  endedAt: null,
};

/** A run of `workflow`, started at `createdAt`, standing as `status`. */
const runOf = (
  id: string,
  workflow: string,
  createdAt: string,
  status: ListedRun["status"]
): ListedRun => ({
  ...running,
  id: runIdSchema.parse(id),
  workflowId: workflowResourceIdSchema.parse(workflow),
  name: workflow,
  status,
  createdAt,
  endedAt: status === "running" ? null : createdAt,
});

/** A day of the week's activity. */
const dayOf = (day: string, completed = 0, failed = 0) => ({
  day,
  completed,
  failed,
  waiting: 0,
  other: 0,
  withPerson: 0,
});

/** The week as core counts the runs of `everyRun`. */
const week: RunActivity = {
  from: "2026-11-29",
  to: "2026-12-05",
  days: [
    dayOf("2026-11-29"),
    dayOf("2026-11-30"),
    dayOf("2026-12-01"),
    dayOf("2026-12-02"),
    dayOf("2026-12-03"),
    dayOf("2026-12-04", 1, 1),
    { ...dayOf("2026-12-05"), other: 1 },
  ],
  runs: { total: 3, withPerson: 0, withoutPerson: 3 },
  decisions: { approved: 0, rejected: 0, timedOut: 0, open: 0 },
  workflows: [
    {
      workflowId: workflowResourceIdSchema.parse("invoices"),
      name: "invoices",
      started: 2,
      completed: 0,
      failed: 1,
      completedAlone: 0,
    },
    {
      workflowId: workflowResourceIdSchema.parse("quotes"),
      name: "quotes",
      started: 1,
      completed: 1,
      failed: 0,
      completedAlone: 1,
    },
  ],
};

const everyRun = [
  running,
  runOf("run-2", "quotes", "2026-12-04T15:00:00.000Z", "completed"),
  runOf("run-3", "invoices", "2026-12-04T08:00:00.000Z", "failed"),
];

/**
 * The page at `/workflows/runs`, its runs `runs` and its week `activity`:
 * each filter the runs were read for, and where it is.
 */
const shown = async ({
  runs = [running],
  activity = null,
}: { runs?: ListedRun[]; activity?: RunActivity | null } = {}) => {
  const reads: RunFilter[] = [];
  const session = {
    members: { list: async () => await Promise.resolve([]) },
    workflowResources: { list: async () => await Promise.resolve([]) },
    workflows: {
      overview: async () => await Promise.resolve([]),
      activity: async () => await Promise.resolve(activity),
      today: async () =>
        await Promise.resolve({
          from: "2026-12-05T00:00:00.000Z",
          now: "2026-12-05T10:00:00.000Z",
          timeZone: "UTC",
          lanes: [],
          cutOff: 0,
          unseen: 0,
        }),
      // The runs under no filter, else those of its status.
      runs: async (filter: RunFilter): Promise<RunsPage> => {
        reads.push(filter);
        await Promise.resolve();
        return {
          runs: runs.filter(
            ({ status }) =>
              filter.status === undefined || filter.status === status
          ),
          more: false,
        };
      },
    },
  };
  const core = {
    withSession: async <T,>(
      action: (given: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const top = createRootRoute();
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { userId: "me", role: "builder" } }),
  });
  const pageAt = {
    id: "/workflows/runs",
    path: "/workflows/runs",
    getParentRoute: () => shell,
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const page = Route.update(pageAt as Parameters<typeof Route.update>[0]);
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([page])]),
    history: createMemoryHistory({ initialEntries: ["/workflows/runs"] }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <SidebarProvider>
          <RouterProvider router={router} />
        </SidebarProvider>
      </I18nProvider>
    );
    await router.load();
  });
  return { reads, address: () => router.state.location.href };
};

/** Lets what was started settle: each read answers on a turn of its own. */
const turns = async (count: number): Promise<void> => {
  for (let turn = 0; turn < count; turn += 1) {
    // oxlint-disable-next-line no-await-in-loop -- one turn after another
    await act(async () => {
      await Promise.resolve();
    });
  }
};

const press = async (element: Element | null | undefined): Promise<void> => {
  await act(async () => {
    if (element instanceof HTMLElement) {
      element.click();
    }
    await Promise.resolve();
  });
};

/** Types `words` into the log's search, as a person does. */
const type = async (words: string): Promise<void> => {
  const search = document.querySelector<HTMLInputElement>(
    'input[aria-label="Search runs"]'
  );
  await act(async () => {
    if (search !== null) {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        "value"
      )?.set?.call(search, words);
      search.dispatchEvent(new Event("input", { bubbles: true }));
    }
    await Promise.resolve();
  });
};

/** The status in the log's bar that starts with `words`. */
const statusNamed = (words: string): Element | undefined =>
  [...document.querySelectorAll('[aria-label="Status"] button')].find((each) =>
    each.textContent.startsWith(words)
  );

/** The words each row of the log opens its run by. */
const rowNames = (): string[] =>
  [...document.querySelectorAll("[data-row-target]")].map((target) =>
    target.textContent.trim()
  );

/** The chips of the filters set over the log. */
const chips = (): string[] =>
  [...document.querySelectorAll('[data-slot="badge"]')]
    .map((chip) => chip.textContent.trim())
    .filter((words) => words.includes(": "));

describe("Workflows › Runs, filtered by status", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("puts the status chosen in the address, reads the runs again for it, and says when none match", async () => {
    const { reads, address } = await shown();
    await turns(10);
    const before = {
      running: document.body.textContent.includes("No runs match"),
      address: address(),
    };
    await press(statusNamed("Failed"));
    await turns(10);

    expect({
      before,
      address: address(),
      reads,
      none: document.body.textContent.includes("No runs match these filters."),
    }).toStrictEqual({
      before: { running: false, address: "/workflows/runs" },
      address: "/workflows/runs?status=failed",
      reads: [{}, { status: "failed" }],
      none: true,
    });
  });

  it("narrows the log to a day pressed on the week, a workflow pressed under it and the words searched, each a chip, until Clear all", async () => {
    await shown({ runs: everyRun, activity: week });
    await turns(10);
    const all = { rows: rowNames(), counts: statusNamed("All")?.textContent };

    // Friday 4 December, the sixth of the week's days.
    await press(
      document.querySelectorAll(
        'section[aria-label="Last 7 days"] fieldset button'
      )[5]
    );
    const day = {
      rows: rowNames(),
      chips: chips(),
      failed: statusNamed("Failed")?.textContent,
    };
    await press(
      document.querySelector('button[aria-label^="invoices"][aria-pressed]')
    );
    const workflow = { rows: rowNames(), chips: chips() };
    await type("nothing like it");
    const none = {
      rows: rowNames(),
      says: document.body.textContent.includes("No runs match these filters."),
    };
    await press(
      [...document.querySelectorAll("button")].find(
        (each) => each.textContent.trim() === "Clear all"
      )
    );

    expect({
      all,
      day,
      workflow,
      none,
      cleared: { rows: rowNames(), chips: chips() },
    }).toStrictEqual({
      all: {
        rows: ["invoices v1", "quotes v1", "invoices v1"],
        counts: "All3",
      },
      day: {
        rows: ["quotes v1", "invoices v1"],
        chips: ["Day: Fri, Dec 4"],
        failed: "Failed1",
      },
      workflow: {
        rows: ["invoices v1"],
        chips: ["Day: Fri, Dec 4", "Workflow: invoices"],
      },
      none: { rows: [], says: true },
      cleared: {
        rows: ["invoices v1", "quotes v1", "invoices v1"],
        chips: [],
      },
    });
  });
});
