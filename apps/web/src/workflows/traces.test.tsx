// @vitest-environment happy-dom
import type { DecisionPage, DecisionView } from "@grasp-os/shared/decisions";
import {
  runIdSchema,
  workflowIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import { workflowRunsListed } from "@grasp-os/shared/workflow-resources";
import type {
  WorkflowActivity,
  WorkflowResourceRun,
} from "@grasp-os/shared/workflow-resources";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  RouterProvider,
  useLoaderData,
} from "@tanstack/react-router";
import { act } from "react";
import type { ComponentProps } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import type { Loaded } from "../core/load-from-core.tsx";
import { pageOf } from "./test-waiting.ts";
import { Traces } from "./traces.tsx";

// A workflow's Traces, for its builders. Before its first run, whether it
// was ever published says what to do first, and Back to Flow leads to
// where it is tested, published and run, starting nothing itself. Then each
// run is a row: how it stands right after when it started, the rest of it
// after that, and how long it took last. Its activity names each version
// by its label and each person by name.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** Traces, with the decisions its page read last. */
const OnItsPage = (props: Omit<ComponentProps<typeof Traces>, "decisions">) => {
  const { decisions } = useLoaderData({ from: "/_shell/workflows/$workflow" });
  return <Traces {...props} decisions={decisions} />;
};

/** Traces with `runs` and the first page of `decisions`, core giving the rest, its published versions labelled as `labels`, at its page's address; its Activity, `activity`, where that shows. */
const shown = async (
  labels: ReadonlyMap<number, string> | undefined,
  runs: WorkflowResourceRun[] = [],
  decisions: DecisionView[] = [],
  activity?: WorkflowActivity[],
  failure?: string
) => {
  const asked = { again: 0 };
  let first: Loaded<DecisionPage> = { state: "ready", data: pageOf(decisions) };
  const cursors: (string | undefined)[] = [];
  const session = {
    decisions: {
      waiting: async (_workflow: string, _run?: string, cursor?: string) => {
        cursors.push(cursor);
        return await Promise.resolve(pageOf(decisions, cursor));
      },
    },
  };
  const rootRoute = createRootRoute();
  const shell = createRoute({ getParentRoute: () => rootRoute, id: "_shell" });
  const page = createRoute({
    getParentRoute: () => shell,
    path: "workflows/$workflow",
    loader: () => ({ decisions: first }),
    component: () => (
      <OnItsPage
        activity={{ state: "ready", data: activity ?? [] }}
        failure={failure}
        labels={labels}
        names={{ me: "ada", people: new Map([["eva", "Eva Bakker"]]) }}
        onPartChange={() => {
          // The part shown stays.
        }}
        onRetry={() => {
          asked.again += 1;
        }}
        part={activity === undefined ? "runs" : "activity"}
        runs={{ state: "ready", data: runs }}
        workflow="wf-invoices"
      />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([shell.addChildren([page])]),
    history: createMemoryHistory({
      initialEntries: ["/workflows/wf-invoices?view=runs"],
    }),
    // Only the pages after the first are read of core: the page reads the rest.
    context: {
      core: {
        withSession: async <T,>(
          action: (on: typeof session) => Promise<T>
        ): Promise<T> => await action(session),
      },
    },
  });
  await act(async () => {
    const host = document.createElement("div");
    document.body.append(host);
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  /** The page read again, its decisions as `next`. */
  const reread = async (next: Loaded<DecisionPage>): Promise<void> => {
    first = next;
    await act(async () => {
      await router.invalidate({ sync: true });
    });
  };
  return { router, asked, cursors, reread };
};

/** What each of `cells` says. */
const textsOf = (cells: string): string[] =>
  [...document.querySelectorAll(cells)].map((cell) => cell.textContent);

/** A run that waits, by its ID. */
const paused = (id: string): WorkflowResourceRun => ({
  id,
  workflowId: "wf-invoices",
  version: 1,
  manifestHash: "manifest",
  buildHash: "build",
  principal: "ada",
  source: "person",
  status: "paused",
  createdAt: "2026-12-01T09:00:00.000Z",
  endedAt: null,
});

/** A decision of run `run` the reader may give: "Pay `about`?". */
const decisionOf = (run: string, about: string): DecisionView => ({
  id: `decision-${run}`,
  workflowResource: {
    id: workflowResourceIdSchema.parse("wf-invoices"),
    name: "invoices",
  },
  workflow: workflowIdSchema.parse("wf-invoices"),
  run: runIdSchema.parse(run),
  description: `Pay ${about}?`,
  status: "open",
  expiresAt: "2026-12-20T09:00:00.000Z",
  revision: "revision-asked",
});

/** The newest runs of a workflow with more of them than core lists. */
const newest = Array.from({ length: workflowRunsListed }, (_, index) =>
  paused(`run-${index + 1}`)
);

/** Where what waits for the reader leads, a row each. */
const waits = (): (string | null)[] =>
  [...document.querySelectorAll('ul[aria-label="Waiting for you"] a')].map(
    (each) => `${each.getAttribute("aria-label")} ${each.getAttribute("href")}`
  );

/** Where the runs' rows lead to an answer, and how often what waits is headed. */
const leads = () => ({
  answers: [...document.querySelectorAll('tbody a[href^="/decisions/"]')].map(
    (link) => link.getAttribute("href")
  ),
  headed: textsOf("h2, h3").filter((words) => words === "Waiting for you")
    .length,
});

/** Presses the button whose words are `label`, and lets core answer. */
const press = async (label: string): Promise<void> => {
  await act(async () => {
    [...document.querySelectorAll("button")]
      .find((each) => each.textContent.trim() === label)
      ?.click();
    for (let turn = 0; turn < 20; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      await Promise.resolve();
    }
  });
};

/** What the ways to more of what waits say. */
const ways = (): string[] =>
  [...document.querySelectorAll("button")]
    .map((each) => each.textContent.trim())
    .filter((words) => words.startsWith("Show"));

/** Whether the way to its older runs shows. */
const older = (): boolean =>
  document.body.textContent.includes("Find older runs");

describe("a workflow's traces", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it.each([
    [
      "never published",
      new Map<number, string>(),
      "Live runs show here once you publish it.",
    ],
    [
      "published",
      new Map([[1, "26.12.1"]]),
      "Each run of the published workflow shows here.",
    ],
    [
      "with versions that couldn't be read",
      undefined,
      "Each run of the published workflow shows here.",
    ],
  ])("say of one %s what will show", async (_name, labels, words) => {
    await shown(labels);

    expect(document.body.textContent).toContain(
      `No live runs yet${words} Tests use sample answers and show their results in Flow.`
    );
  });

  it("say how a run stands right after when it started, and keep the rest of it", async () => {
    await shown(new Map([[1, "26.12.1"]]), [
      {
        id: "run-1",
        workflowId: "wf-invoices",
        version: 1,
        manifestHash: "manifest",
        buildHash: "build",
        principal: "ada",
        source: "person",
        status: "failed",
        createdAt: "2026-12-01T09:00:00.000Z",
        endedAt: "2026-12-02T09:00:00.000Z",
      },
    ]);

    expect({
      heads: textsOf("thead th"),
      run: textsOf("tbody tr > *"),
    }).toStrictEqual({
      heads: [
        "Started",
        "Status",
        "What started it",
        "Version",
        "Who",
        "Duration",
      ],
      run: [
        expect.stringContaining("Dec 1, 2026"),
        "Failed",
        "By hand",
        "26.12.1",
        "You",
        "1d",
      ],
    });
  });

  it("name in its activity each version by its label and each person by name", async () => {
    await shown(
      new Map([[1, "26.12.1"]]),
      [],
      [],
      [
        {
          kind: "run",
          change: "ended",
          at: "2026-12-02T09:00:00.000Z",
          runId: "run-2",
          principal: "eva",
          version: 1,
          status: "completed",
        },
        {
          kind: "run",
          change: "started",
          at: "2026-12-01T09:00:00.000Z",
          runId: "run-1",
          principal: "ada",
          version: 1,
          status: "running",
        },
        {
          kind: "version",
          at: "2026-11-30T09:00:00.000Z",
          by: "eva",
          version: 1,
        },
      ]
    );

    expect(
      textsOf('[aria-label="Activity"] [data-slot="item-title"]')
    ).toStrictEqual([
      "Run for Eva Bakker: Done · version 26.12.1",
      "Run started for you · version 26.12.1",
      "Eva Bakker published version 26.12.1",
    ]);
  });

  it("lead from a run that waits for the reader's answer to that answer, and only from it", async () => {
    await shown(
      new Map([[1, "26.12.1"]]),
      [paused("run-1"), paused("run-2")],
      [decisionOf("run-2", "Globex")]
    );

    expect(
      [...document.querySelectorAll("tbody tr")].map((row) =>
        row.querySelector('a[href^="/decisions/"]')?.getAttribute("href")
      )
    ).toStrictEqual([undefined, "/decisions/decision-run-2"]);
  });

  it("lead to every answer that waits for the reader, over the runs, also of a run older than those listed", async () => {
    await shown(new Map([[1, "26.12.1"]]), newest, [
      decisionOf("run-1", "Globex"),
      ...Array.from({ length: 48 }, (_, index) =>
        decisionOf(`run-older-${index}`, `Supplier ${index}`)
      ),
      decisionOf("run-before-all", "Acme"),
    ]);
    const first = waits();
    await press("Show all 50");

    expect(first).toHaveLength(5);
    expect(waits()).toHaveLength(50);
    expect(waits().at(-1)).toBe(
      "Decide: Pay Acme? /decisions/decision-run-before-all"
    );
    expect(ways()).toStrictEqual([]);
  });

  it("read the answers past core's first page a page at a time, never calling those read all of them", async () => {
    const { cursors } = await shown(
      new Map([[1, "26.12.1"]]),
      newest,
      Array.from({ length: 51 }, (_, index) =>
        decisionOf(`run-asks-${index + 1}`, `Supplier ${index + 1}`)
      )
    );
    const folded = { waits: waits().length, ways: ways() };
    await press("Show more");
    const read = { waits: waits().length, ways: ways(), cursors: [...cursors] };
    await press("Show more");

    expect({
      folded,
      read,
      all: { waits: waits().length, ways: ways(), cursors },
      last: waits().at(-1),
    }).toStrictEqual({
      folded: { waits: 5, ways: ["Show more"] },
      // Unfolded, with nothing more asked of core.
      read: { waits: 50, ways: ["Show more"], cursors: [] },
      all: { waits: 51, ways: [], cursors: ["50"] },
      last: "Decide: Pay Supplier 51? /decisions/decision-run-asks-51",
    });
  });

  it("lead to no answer read before once what waits couldn't be read, and say so once", async () => {
    const { cursors, reread } = await shown(
      new Map([[1, "26.12.1"]]),
      [paused("run-51")],
      Array.from({ length: 51 }, (_, index) =>
        decisionOf(`run-${index + 1}`, `Supplier ${index + 1}`)
      )
    );
    await press("Show more");
    await press("Show more");
    const read = leads();
    await reread({ state: "refused", message: "What waits wasn't read" });

    expect({ read, unread: leads(), waits: waits(), cursors }).toStrictEqual({
      read: { answers: ["/decisions/decision-run-51"], headed: 1 },
      unread: { answers: [], headed: 1 },
      waits: [],
      cursors: ["50"],
    });
  });

  it("offer the older runs beside the runs alone, and say why what shows may be behind, with the way to read it again", async () => {
    const { asked } = await shown(
      new Map([[1, "26.12.1"]]),
      newest,
      [],
      undefined,
      "Grasp couldn't follow its runs."
    );
    const beside = older();
    const why = document.querySelector('[role="alert"]')?.textContent;
    act(() => {
      [...document.querySelectorAll("button")]
        .find((each) => each.textContent.trim() === "Try again")
        ?.click();
    });
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await shown(new Map([[1, "26.12.1"]]), newest, [], []);

    expect({ beside, why, ...asked, activity: older() }).toStrictEqual({
      beside: true,
      why: "Grasp couldn't follow its runs.",
      again: 1,
      activity: false,
    });
  });

  it("lead back to Flow", async () => {
    const { router } = await shown(new Map());
    await act(async () => {
      [...document.querySelectorAll("a")]
        .find((link) => link.textContent === "Back to Flow")
        ?.click();
      await router.load();
    });

    expect(router.state.location.href).toBe("/workflows/wf-invoices");
  });
});
