import type { DecisionPage, DecisionView } from "@grasp-os/shared/decisions";
// @vitest-environment happy-dom
import {
  runIdSchema,
  workflowIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import type {
  WorkflowResourceRun,
  WorkflowRunTold,
} from "@grasp-os/shared/workflow-resources";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
  useRouterState,
} from "@tanstack/react-router";
import type { AnyRouter } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import type { Loaded } from "../core/load-from-core.tsx";
import { PageWithPanel } from "../frame/page-panel.tsx";
import { useLiveRuns } from "./live-runs.ts";
import { WorkflowRunsPanel } from "./runs-panel.tsx";
import { pageOf } from "./test-waiting.ts";
import { WorkflowMenu } from "./workflow-menu.tsx";

// A workflow's runs beside its canvas as they go, against core's
// workflowResources and decisions faked as core answers them: a run the
// page read going is followed (`watchRun`), and when core tells it
// changed, the runs and what waits on the reader are read again. A
// decision it raises shows under Waiting for you and in the menu's count, and
// once it ends the panel shows it done, with no reload of the page; then
// nothing is followed any more. A run started on the page stays followed
// however many start after it, and a read that failed says so only while
// what it was for is followed.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const settled = async (): Promise<void> => {
  await act(async () => {
    for (let turn = 0; turn < 20; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      await Promise.resolve();
    }
  });
};

/** A run started from the canvas, going. */
const started: WorkflowResourceRun = {
  id: "run-2",
  workflowId: "wf-invoices",
  version: 1,
  manifestHash: "manifest",
  buildHash: "build",
  principal: "ada",
  source: "person",
  status: "running",
  createdAt: "2026-12-01T09:00:00.000Z",
  endedAt: null,
};

/** The decision it raises, waiting on the reader. */
const raised: DecisionView = {
  id: "decision-1",
  workflowResource: {
    id: workflowResourceIdSchema.parse("wr-1"),
    name: "invoices",
  },
  workflow: workflowIdSchema.parse("invoices"),
  run: runIdSchema.parse("run-2"),
  description: "Pay Globex the 500 it asked for?",
  status: "open",
  expiresAt: "2026-12-20T09:00:00.000Z",
  revision: "revision-1",
};

/** One of many decisions, for supplier `index`. */
const asking = (index: number): DecisionView => ({
  ...raised,
  id: `decision-${index}`,
  description: `Pay supplier ${index}?`,
});

/** What core lists now: the workflow's runs, and what waits on the reader. */
let listed: WorkflowResourceRun[] = [];
let waiting: DecisionView[] = [];

/** How often the page itself was read, and what core told, by run. */
let pageReads = 0;
/** Whether core's list of runs fails now. */
let unreachable = false;
const tellers = new Map<string, (told: WorkflowRunTold) => void>();
let released = 0;

const workflowResources = {
  runs: async (): Promise<WorkflowResourceRun[]> => {
    if (unreachable) {
      throw new Error("Grasp can't be reached");
    }
    return await Promise.resolve(listed);
  },
  watchRun: async (
    _workflow: string,
    runId: string,
    onTold: (told: WorkflowRunTold) => void
  ) => {
    tellers.set(runId, onTold);
    return await Promise.resolve({
      release: async () => {
        released += 1;
        tellers.delete(runId);
        await Promise.resolve();
      },
      endedBy: async () => await Promise.resolve(null),
      [Symbol.dispose]: () => {
        // Nothing more held.
      },
    });
  },
};
const decisions = {
  waiting: async (
    _workflow: string,
    _run?: string,
    cursor?: string
  ): Promise<DecisionPage> => await Promise.resolve(pageOf(waiting, cursor)),
};

const core = {
  withSession: async <T,>(
    action: (session: {
      workflowResources: typeof workflowResources;
      decisions: typeof decisions;
    }) => Promise<T>
  ): Promise<T> => await action({ workflowResources, decisions }),
};

/** What the page read, as its route reads it. */
interface PageRead {
  runs: Loaded<WorkflowResourceRun[]>;
  decisions: Loaded<DecisionPage>;
}

/** The run Start starts, as core answers it. */
let begun = "run-2";

/** The router the page is open in. */
let opening: AnyRouter | undefined;

const isRead = (value: unknown): value is PageRead =>
  typeof value === "object" && value !== null && "runs" in value;

/** What waits before the page read any. */
const unreadYet: Loaded<DecisionPage> = { state: "ready", data: pageOf([]) };

/** The workflow's canvas: the menu in its bar and the runs beside it, as they go. */
const WorkflowPage = () => {
  const loaded: unknown = useRouterState<AnyRouter>({
    select: ({ matches }) => matches.at(-1)?.loaderData,
  });
  const read = isRead(loaded) ? loaded : undefined;
  const live = useLiveRuns(
    "wf-invoices",
    read?.runs ?? { state: "ready", data: [] },
    read?.decisions ?? unreadYet
  );
  return (
    <>
      <WorkflowMenu
        workflow="wf-invoices"
        name="Invoices"
        view={undefined}
        admin={false}
        builder={true}
        paused={false}
        blocked={null}
        waiting={
          live.decisions.state === "ready" ? live.decisions.data.total : 0
        }
      />
      {/* Run's start, as the canvas's makes it: the run it started taken first. */}
      <button
        onClick={() => {
          void (async () => {
            live.started(begun);
            await opening?.invalidate({ sync: true });
          })();
        }}
        type="button"
      >
        Start
      </button>
      <WorkflowRunsPanel
        builder={false}
        decisions={live.decisions}
        failure={live.failure}
        names={{ people: new Map([["ada", "Ada"]]), me: "ada" }}
        onAllRuns={() => {
          // Not offered to a reader.
        }}
        onRetry={() => {
          live.retry();
        }}
        runs={live.runs}
        workflow="wf-invoices"
      />
    </>
  );
};

/** A ResizeObserver that never tells: the card stays as wide as it is. */
class Still {
  readonly #watched = new Set<Element>();
  observe(target: Element) {
    this.#watched.add(target);
  }
  disconnect() {
    this.#watched.clear();
  }
}

const opened = async (): Promise<void> => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ width: 1200, height: 800 })
  );
  const top = createRootRoute({ component: Outlet });
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    component: () => (
      <PageWithPanel>
        <Outlet />
      </PageWithPanel>
    ),
  });
  const page = createRoute({
    getParentRoute: () => shell,
    path: "workflows/$workflow",
    loader: async (): Promise<PageRead> => {
      pageReads += 1;
      return await Promise.resolve({
        runs: { state: "ready" as const, data: listed },
        decisions: { state: "ready" as const, data: pageOf(waiting) },
      });
    },
    component: WorkflowPage,
  });
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([page])]),
    history: createMemoryHistory({
      initialEntries: ["/workflows/wf-invoices"],
    }),
    context: { core },
  });
  opening = router;
  await act(async () => {
    const host = document.createElement("div");
    document.body.append(host);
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
  await settled();
};

/** Core tells the page run `runId` changed. */
const told = async (runId: string): Promise<void> => {
  await act(async () => {
    tellers.get(runId)?.({});
    await Promise.resolve();
  });
  await settled();
};

/** What the panel shows: the cards that wait, each recent run's status, and the menu's name. */
const shown = () => ({
  waiting: [...document.querySelectorAll('aside[aria-label="Runs"] h4')].map(
    (heading) => heading.textContent
  ),
  runs: [
    ...document.querySelectorAll(
      'aside[aria-label="Runs"] [aria-label="Recent runs"] [data-slot=badge]'
    ),
  ].map((status) => status.textContent),
  toggle: document
    .querySelector('button[aria-label^="Workflow menu"]')
    ?.getAttribute("aria-label"),
});

/** The button whose words are `label`. */
const button = (label: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find(
    (each) => each.textContent.trim() === label
  );
  if (found === undefined) {
    throw new Error(`No ${label} button`);
  }
  return found;
};

const hasButton = (label: string): boolean =>
  [...document.querySelectorAll("button")].some(
    (each) => each.textContent.trim() === label
  );

/** What the panel says went wrong. */
const alerts = (): (string | null)[] =>
  [...document.querySelectorAll('aside[aria-label="Runs"] [role="alert"]')].map(
    (alert) => alert.textContent
  );

describe("a workflow's runs beside its canvas, as they go", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", Still);
    listed = [started];
    waiting = [];
    pageReads = 0;
    released = 0;
    unreachable = false;
    begun = "run-2";
    tellers.clear();
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    document.body.replaceChildren();
  });

  it("shows the decision a run started here raises, then the run done, with no reload, and then follows nothing", async () => {
    await opened();
    const first = shown();
    listed = [{ ...started, status: "paused" }];
    waiting = [raised];
    await told("run-2");
    const asked = shown();
    listed = [
      { ...started, status: "completed", endedAt: "2026-12-01T09:05:00.000Z" },
    ];
    waiting = [];
    await told("run-2");

    expect({
      first,
      asked,
      ended: shown(),
      pageReads,
      followed: [...tellers.keys()],
      released,
    }).toStrictEqual({
      first: {
        waiting: [],
        runs: ["Running"],
        toggle: "Workflow menu",
      },
      asked: {
        waiting: [raised.description],
        runs: ["Waiting"],
        toggle: "Workflow menu, 1 thing waiting for you",
      },
      ended: {
        waiting: [],
        runs: ["Done"],
        toggle: "Workflow menu",
      },
      pageReads: 1,
      followed: [],
      released: 1,
    });
  });

  it("keeps following a run started here as three newer ones start, and shows the decision it then raises", async () => {
    listed = [];
    await opened();
    listed = [started];
    await act(async () => {
      button("Start").click();
      await Promise.resolve();
    });
    await settled();
    // Three runs a trigger started meanwhile, newer than it, read with the page.
    const newer = ["run-3", "run-4", "run-5"].map((id, index) => ({
      ...started,
      id,
      principal: "trigger",
      createdAt: `2026-12-01T09:0${String(index + 1)}:00.000Z`,
    }));
    listed = [...newer.toReversed(), started];
    await act(async () => {
      await opening?.invalidate({ sync: true });
    });
    await settled();
    const followed = [...tellers.keys()].toSorted();
    listed = [...newer.toReversed(), { ...started, status: "paused" }];
    waiting = [raised];
    await told("run-2");

    expect({ followed, waiting: shown().waiting }).toStrictEqual({
      // Its own first, then the newest of the others: three at most.
      followed: ["run-2", "run-4", "run-5"],
      waiting: [raised.description],
    });
  });

  it("reads the next page of what waits as asked, and keeps the pages read as a run's change reads them again", async () => {
    waiting = Array.from({ length: 51 }, (_, index) => asking(index + 1));
    await opened();
    const first = shown();
    await act(async () => {
      button("Show more").click();
      await Promise.resolve();
    });
    await settled();
    const all = shown().waiting;
    // The run asks once more, so the first page ends one earlier.
    waiting = [asking(0), ...waiting];
    await told("run-2");

    expect({
      first: { cards: first.waiting.length, toggle: first.toggle },
      all: { cards: all.length, last: all.at(-1) },
      again: shown().waiting,
      toggle: shown().toggle,
      more: hasButton("Show more"),
    }).toStrictEqual({
      // How many wait in all, not how many are read.
      first: { cards: 50, toggle: "Workflow menu, 51 things waiting for you" },
      all: { cards: 51, last: "Pay supplier 51?" },
      again: Array.from({ length: 52 }, (_, index) => `Pay supplier ${index}?`),
      toggle: "Workflow menu, 52 things waiting for you",
      more: false,
    });
  });

  it("says a read that failed only while the runs it was for go on: once they ended, neither it nor Try again stays", async () => {
    await opened();
    unreachable = true;
    await told("run-2");
    const failed = { alerts: alerts(), retry: hasButton("Try again") };
    // The run ended meanwhile, and the page is read again.
    unreachable = false;
    listed = [
      { ...started, status: "completed", endedAt: "2026-12-01T09:05:00.000Z" },
    ];
    await act(async () => {
      await opening?.invalidate({ sync: true });
    });
    await settled();

    expect({
      failed,
      after: {
        alerts: alerts(),
        retry: hasButton("Try again"),
        runs: shown().runs,
      },
      followed: [...tellers.keys()],
    }).toStrictEqual({
      failed: { alerts: [expect.any(String)], retry: true },
      after: { alerts: [], retry: false, runs: ["Done"] },
      followed: [],
    });
  });
});
