import type { DecisionView } from "@grasp-os/shared/decisions";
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

import { PageWithPanel } from "../frame/page-panel.tsx";
import { useLiveRuns } from "./live-runs.ts";
import { RunsToggle, WorkflowRunsPanel } from "./runs-panel.tsx";

// A workflow's runs beside its canvas as they go, against core's
// workflowResources and decisions faked as core answers them: a run the
// page read going is followed (`watchRun`), and when core tells it
// changed, the runs and what waits on the reader are read again. A
// decision it raises shows under Waiting for you and on Runs's count, and
// once it ends the panel shows it done, with no reload of the page; then
// nothing is followed any more.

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

/** What core lists now: the workflow's runs, and what waits on the reader. */
let listed: WorkflowResourceRun[] = [];
let waiting: DecisionView[] = [];

/** How often the page itself was read, and what core told, by run. */
let pageReads = 0;
const tellers = new Map<string, (told: WorkflowRunTold) => void>();
let released = 0;

const workflowResources = {
  runs: async (): Promise<WorkflowResourceRun[]> =>
    await Promise.resolve(listed),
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
  waiting: async (): Promise<DecisionView[]> => await Promise.resolve(waiting),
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
  runs: WorkflowResourceRun[];
  decisions: DecisionView[];
}

const isRead = (value: unknown): value is PageRead =>
  typeof value === "object" && value !== null && "runs" in value;

/** The workflow's canvas: Runs in its bar and the runs beside it, as they go. */
const WorkflowPage = () => {
  const loaded: unknown = useRouterState<AnyRouter>({
    select: ({ matches }) => matches.at(-1)?.loaderData,
  });
  const read = isRead(loaded) ? loaded : { runs: [], decisions: [] };
  const live = useLiveRuns(
    "wf-invoices",
    { state: "ready", data: read.runs },
    read.decisions
  );
  return (
    <>
      <RunsToggle waiting={live.decisions.length} />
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
      return await Promise.resolve({ runs: listed, decisions: waiting });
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

/** What the panel shows: the cards that wait, each recent run's status, and Runs's words. */
const shown = () => ({
  waiting: [...document.querySelectorAll('aside[aria-label="Runs"] h4')].map(
    (heading) => heading.textContent
  ),
  runs: [
    ...document.querySelectorAll(
      'aside[aria-label="Runs"] [aria-label="Recent runs"] [data-slot=badge]'
    ),
  ].map((status) => status.textContent),
  toggle: [...document.querySelectorAll("button")]
    .find((each) => each.textContent.trim().startsWith("Runs"))
    ?.textContent.trim(),
});

describe("a workflow's runs beside its canvas, as they go", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", Still);
    listed = [started];
    waiting = [];
    pageReads = 0;
    released = 0;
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
        toggle: "Runs",
      },
      asked: {
        waiting: [raised.description],
        runs: ["Waiting"],
        toggle: "Runs11 thing waiting for you",
      },
      ended: {
        waiting: [],
        runs: ["Done"],
        toggle: "Runs",
      },
      pageReads: 1,
      followed: [],
      released: 1,
    });
  });
});
