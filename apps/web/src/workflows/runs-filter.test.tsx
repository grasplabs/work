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
import { pageOf } from "./test-waiting.ts";

// Workflows › Runs through its route, against core's workflows faked at
// the session: the status chosen in its pills goes into the address, the
// runs are read again for it, and a filter nothing matches says so; the
// last days' runs are one line under the title, and each row opens its
// run beside the list, named in the address. Core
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
  source: "schedule",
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
});

/** The week as core counts the runs of `everyRun`. */
const week: RunActivity = {
  runs: { total: 3 },
  days: [
    dayOf("2026-11-29"),
    dayOf("2026-11-30"),
    dayOf("2026-12-01"),
    dayOf("2026-12-02"),
    dayOf("2026-12-03"),
    dayOf("2026-12-04", 1, 1),
    dayOf("2026-12-05"),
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
  pageSize = 100,
  at = "/workflows/runs",
  onRuns,
}: {
  runs?: ListedRun[];
  activity?: RunActivity | null;
  /** How many runs core lists at a time. */
  pageSize?: number;
  /** The address it opens at. */
  at?: string;
  /** Optional custom handler for `workflows.runs` reads. */
  onRuns?: (
    filter: RunFilter,
    fallback: () => Promise<RunsPage>
  ) => Promise<RunsPage>;
} = {}) => {
  const reads: RunFilter[] = [];
  const session = {
    members: { list: async () => await Promise.resolve([]) },
    decisions: { waiting: async () => await Promise.resolve(pageOf([])) },
    workflowResources: {
      list: async () => await Promise.resolve([]),
      get: async () => await Promise.resolve({ role: "builder" }),
      runFiles: async () => await Promise.resolve(null),
      run: async (workflowId: string, id: string) =>
        await Promise.resolve({
          ...running,
          workflowId,
          id,
          status: "failed",
          principal: "another",
          source: "email",
          endedAt: "2026-12-05T09:00:01.000Z",
        }),
      runTrace: async () =>
        await Promise.resolve({
          runId: "run-3",
          version: 1,
          status: "failed",
          diagram: {
            tasks: [
              {
                id: "read",
                kind: "call",
                label: "Read <b>mail</b>",
                scopes: [],
              },
            ],
          },
          tasks: [{ task: "read", state: "reached" }],
          steps: [],
          truncated: true,
          detailsRemoved: false,
        }),
    },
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
      // The runs its filter lets through, `pageSize` at a time.
      runs: async (filter: RunFilter): Promise<RunsPage> => {
        reads.push(filter);
        const fallback = async (): Promise<RunsPage> => {
          await Promise.resolve();
          const matched = runs.filter(
            ({ status, workflowId }) =>
              (filter.status === undefined || filter.status === status) &&
              (filter.workflow === undefined || filter.workflow === workflowId)
          );
          const from = Number(filter.after ?? 0);
          const to = from + pageSize;
          return {
            runs: matched.slice(from, to),
            next: to < matched.length ? String(to) : null,
          };
        };
        return onRuns === undefined
          ? await fallback()
          : await onRuns(filter, fallback);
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
    history: createMemoryHistory({ initialEntries: [at] }),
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

/** The status pill that starts with `words`. */
const statusNamed = (words: string): Element | undefined =>
  [...document.querySelectorAll('[aria-label="Status"] button')].find((each) =>
    each.textContent.startsWith(words)
  );

/** The runs its rows open, in their order. */
const rows = (): (string | null)[] =>
  [...document.querySelectorAll("a[data-row-target]")].map((link) =>
    new URLSearchParams(link.getAttribute("href")?.split("?")[1]).get("run")
  );

/** The way to the runs after those shown, if there is one. */
const older = (): Element | undefined =>
  [...document.querySelectorAll("button")].find((each) =>
    each.textContent.includes("Show older runs")
  );

describe("Workflows › Runs, filtered by status and workflow", () => {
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
      none: document.body.textContent.includes("No runs match this filter."),
    }).toStrictEqual({
      before: { running: false, address: "/workflows/runs" },
      address: "/workflows/runs?status=failed",
      reads: [{}, { status: "failed" }],
      none: true,
    });
  });

  it("lists the runs of the workflow a link names, read for it, and older ones under them as asked, each once", async () => {
    const { reads } = await shown({
      at: "/workflows/runs?workflow=invoices",
      runs: everyRun,
      pageSize: 1,
    });
    await turns(10);
    const first = rows();
    await press(older());
    await turns(10);

    expect({ first, all: rows(), more: older(), reads }).toStrictEqual({
      first: ["run-1"],
      all: ["run-1", "run-3"],
      more: undefined,
      reads: [{ workflow: "invoices" }, { workflow: "invoices", after: "1" }],
    });
  });

  it("says the last days' runs in one line under the title, and opens each run from its row", async () => {
    await shown({ runs: everyRun, activity: week });
    await turns(10);

    expect({
      summary: document.body.textContent.includes(
        "3 runs in the last 7 days · 1 failed"
      ),
      rows: [...document.querySelectorAll("a[data-row-target]")].map((link) =>
        link.getAttribute("href")
      ),
    }).toStrictEqual({
      summary: true,
      rows: [
        "/workflows/runs?run=run-1&of=invoices",
        "/workflows/runs?run=run-2&of=quotes",
        "/workflows/runs?run=run-3&of=invoices",
      ],
    });

    await press(document.querySelector('a[data-row-target][href*="run-3"]'));
    await turns(10);
    const panel = document.querySelector('[role="dialog"]');
    expect(panel?.textContent).toContain("Read <b>mail</b>");
    expect(panel?.textContent).toContain("Showing the first part of this run");
    expect(panel?.textContent).toContain("Only the person it ran for");
  });

  it("ignores a late older-runs response after switching filters even when both filters share the same cursor", async () => {
    const failedFirst = runOf(
      "run-failed-1",
      "invoices",
      "2026-12-05T09:00:01.000Z",
      "failed"
    );
    const runningSecond = runOf(
      "run-running-2",
      "invoices",
      "2026-12-05T08:30:00.000Z",
      "running"
    );
    const failedThird = runOf(
      "run-failed-3",
      "invoices",
      "2026-12-05T08:00:01.000Z",
      "failed"
    );
    const staleOlder = Promise.withResolvers<RunsPage>();
    await shown({
      runs: [failedFirst, runningSecond, failedThird],
      pageSize: 1,
      onRuns: async (filter, fallback) => {
        if (filter.status === undefined && filter.after === "1") {
          return await staleOlder.promise;
        }
        return await fallback();
      },
    });
    await turns(10);
    expect(rows()).toStrictEqual(["run-failed-1"]);

    // Start loading older runs under All (after: "1"), then switch to Failed
    // which also has next: "1" on its first page.
    await press(older());
    await press(statusNamed("Failed"));
    await turns(10);
    expect(rows()).toStrictEqual(["run-failed-1"]);

    // Late All older-runs response returns a running row: must not append to Failed.
    await act(async () => {
      staleOlder.resolve({ runs: [runningSecond], next: "2" });
      await staleOlder.promise;
    });
    await turns(10);

    expect(rows()).toStrictEqual(["run-failed-1"]);
  });
});
