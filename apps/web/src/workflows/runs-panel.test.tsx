// @vitest-environment happy-dom
import { decisionErrors } from "@grasp-os/shared/decisions";
import type { DecisionView } from "@grasp-os/shared/decisions";
import {
  runIdSchema,
  workflowIdSchema,
  workflowResourceIdSchema,
} from "@grasp-os/shared/ids";
import type { WorkflowResourceRun } from "@grasp-os/shared/workflow-resources";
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
  useLoaderData,
  useSearch,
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
import { RunsToggle, WorkflowRunsPanel } from "./runs-panel.tsx";

// A workflow's runs beside its canvas, as the frame seats them, with the
// bar's Runs that shows and hides them and says how many answers wait:
// open beside the canvas where the card has room, never laid over it
// unasked where it hasn't (a phone, or beside the docked chat), and there
// Runs opens them in a sheet. Runs says the panel shows only while it
// does, however it went (the sheet closed, the card narrowed, All runs
// opened). A wait answered in it, against core's decisions faked as core
// answers them, is said to a screen reader, and focus goes on in it.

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

const ran: WorkflowResourceRun = {
  id: "run-1",
  workflowId: "wf-invoices",
  version: 1,
  manifestHash: "manifest",
  buildHash: "build",
  principal: "ada",
  status: "completed",
  createdAt: "2026-12-01T09:00:00.000Z",
  endedAt: "2026-12-01T09:01:00.000Z",
};

/** A wait on the reader, as core serves it while open. */
const wait: DecisionView = {
  id: "decision-1",
  workflowResource: {
    id: workflowResourceIdSchema.parse("wr-1"),
    name: "invoices",
  },
  workflow: workflowIdSchema.parse("invoices"),
  run: runIdSchema.parse("run-1"),
  description: "Pay Globex the 500 it asked for?",
  status: "open",
  expiresAt: "2026-12-20T09:00:00.000Z",
  revision: "revision-1",
};

/** What the page reads of core: the waits on the reader, as core lists them now. */
let waiting: DecisionView[] = [];

/** Whether the reader builds the workflow, who has All runs. */
let builds = false;

/** The router the page is open in. */
let opening: AnyRouter | undefined;

/** The workflow's page, as its route lays it: on its canvas Runs in its bar and the runs in its panel; Runs and tests as its view. */
const WorkflowPage = ({
  view,
  decisions,
}: {
  view: string | undefined;
  decisions: DecisionView[];
}) => {
  if (view === "runs") {
    return <p>Runs and tests</p>;
  }
  return (
    <>
      <RunsToggle waiting={decisions.length} />
      <p>The canvas</p>
      <WorkflowRunsPanel
        builder={builds}
        decisions={decisions}
        names={{ people: new Map([["ada", "Ada"]]), me: "max" }}
        onAllRuns={() => {
          void opening?.navigate({
            to: "/workflows/$workflow",
            params: { workflow: "wf-invoices" },
            search: { view: "runs" },
          });
        }}
        runs={{ state: "ready", data: [ran] }}
        workflow="wf-invoices"
      />
    </>
  );
};

/** The page, with what its route read and asked for, as the workflow's route reads them. */
const OnItsPage = () => {
  const { decisions } = useLoaderData({ from: "/_shell/workflows/$workflow" });
  const { view } = useSearch({ from: "/_shell/workflows/$workflow" });
  return <WorkflowPage decisions={decisions} view={view} />;
};

/** What watches the card's size: told when the window changes under a drawn frame. */
const watchers = new Set<() => void>();

/** A ResizeObserver this test tells, as the browser's would be told. */
class Watching {
  readonly #told: () => void;
  constructor(told: () => void) {
    this.#told = told;
  }
  observe() {
    watchers.add(this.#told);
  }
  disconnect() {
    watchers.delete(this.#told);
  }
}

/** The card made `width` across. */
const cardOf = (width: number) => {
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ width, height: 800 })
  );
};

/** The card made `width` across under the drawn page. */
const resizedTo = async (width: number): Promise<void> => {
  cardOf(width);
  await act(async () => {
    for (const told of watchers) {
      told();
    }
    await Promise.resolve();
  });
  await settled();
};

/** The workflow's canvas, on a card `width` across, against core's decisions faked as `decisions`. */
const opened = async (
  width: number,
  decisions: Readonly<Record<string, unknown>> = {}
): Promise<void> => {
  cardOf(width);
  const core = {
    withSession: async <T,>(
      action: (session: { decisions: typeof decisions }) => Promise<T>
    ): Promise<T> => await action({ decisions }),
  };
  const top = createRootRoute({ component: Outlet });
  // The app's shell, as the workflow's route is seated in it.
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
    validateSearch: (search: Record<string, unknown>) => ({
      view: typeof search.view === "string" ? search.view : undefined,
    }),
    loader: () => ({ decisions: waiting }),
    component: OnItsPage,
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

/** The button whose words are `label`, from its start (Runs carries a count after its word). */
const button = (label: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find((each) =>
    each.textContent.trim().startsWith(label)
  );
  if (found === undefined) {
    throw new Error(`No ${label} button`);
  }
  return found;
};

/** Presses the button `label`, and lets what it started settle. */
const press = async (label: string): Promise<void> => {
  await act(async () => {
    button(label).click();
    await Promise.resolve();
  });
  await settled();
};

/** The Runs button in the bar. */
const toggle = (): HTMLButtonElement => button("Runs");

/** Where the runs stand: beside the canvas, in a sheet over it, or out of sight; and whether Runs says they show. */
const seen = () => {
  const runs = document.querySelector('aside[aria-label="Runs"]');
  let where = "none";
  if (runs !== null) {
    where =
      runs.closest('[data-slot="app-shell-page-panel"]') === null
        ? "sheet"
        : "beside";
  }
  return { where, expanded: toggle().getAttribute("aria-expanded") };
};

/** What the page's live regions have said: the design kit's pair, which `announce` speaks through. */
const said = (): string =>
  [...document.querySelectorAll("[data-ui-sdk-announcer]")]
    .map((region) => region.textContent.trim())
    .join(" ");

/** The panel's card for the wait, while it shows: the innermost part that asks it. */
const card = (): Element | null =>
  [...document.querySelectorAll('aside[aria-label="Runs"] section')].findLast(
    (part) => part.textContent.includes(wait.description)
  ) ?? null;

describe("a workflow's runs beside its canvas", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", Watching);
    waiting = [];
    builds = false;
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    opening = undefined;
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    watchers.clear();
    document.body.replaceChildren();
  });

  it("stand beside the canvas where the card has room, each run a link to its page, and Runs hides and shows them", async () => {
    await opened(1200);
    const first = seen();
    const link = document
      .querySelector('aside[aria-label="Runs"] a')
      ?.getAttribute("href");
    await press("Runs");
    const hidden = seen();
    await press("Runs");
    expect({ first, link, hidden, again: seen() }).toStrictEqual({
      first: { where: "beside", expanded: "true" },
      link: "/workflows/wf-invoices/runs/run-1",
      hidden: { where: "none", expanded: "false" },
      again: { where: "beside", expanded: "true" },
    });
  });

  it("never cover the canvas unasked where the card is narrow: Runs opens them in a sheet, and Escape closes it", async () => {
    await opened(390);
    const first = seen();
    await press("Runs");
    const asked = seen();
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await Promise.resolve();
    });
    await settled();
    expect({ first, asked, closed: seen() }).toStrictEqual({
      first: { where: "none", expanded: "false" },
      asked: { where: "sheet", expanded: "true" },
      closed: { where: "none", expanded: "false" },
    });
  });

  it("say they are closed once the card narrows under them, and one press opens them in a sheet", async () => {
    await opened(1200);
    await press("Runs");
    await press("Runs");
    const reopened = seen();
    await resizedTo(390);
    const narrowed = seen();
    await press("Runs");
    expect({ reopened, narrowed, asked: seen() }).toStrictEqual({
      reopened: { where: "beside", expanded: "true" },
      narrowed: { where: "none", expanded: "false" },
      asked: { where: "sheet", expanded: "true" },
    });
  });

  it("close their sheet as a builder opens All runs, and say so back on the canvas, where one press opens them again", async () => {
    builds = true;
    await opened(390);
    await press("Runs");
    await press("All runs");
    const away = {
      view: document.body.textContent.includes("Runs and tests"),
      sheet: document.querySelector('[role="dialog"]') !== null,
    };
    await act(async () => {
      await opening?.navigate({
        to: "/workflows/$workflow",
        params: { workflow: "wf-invoices" },
      });
    });
    await settled();
    const back = seen();
    await press("Runs");
    expect({ away, back, asked: seen() }).toStrictEqual({
      away: { view: true, sheet: false },
      back: { where: "none", expanded: "false" },
      asked: { where: "sheet", expanded: "true" },
    });
  });

  it.each([
    ["Approve", "approved", "Approved by Max"],
    ["Decline", "rejected", "Declined by Max"],
  ] as const)(
    "take the answer %s to a wait: Runs counts it, the answer is said, the card goes and focus goes on to the runs",
    async (answer, status, words) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      waiting = [wait];
      const answered: DecisionView = {
        ...wait,
        status,
        decided: { by: { userId: "max", name: "Max" }, at: wait.expiresAt },
      };
      await opened(1200, {
        review: async (_id: string, given: { approved: boolean }) =>
          await Promise.resolve({
            state: "review",
            decision: wait,
            response: given,
          }),
        confirm: async () =>
          await Promise.resolve({
            confirmation: "confirmation-1",
            expiresAt: wait.expiresAt,
          }),
        answer: async () => {
          // Answered: core lists it no more.
          waiting = [];
          return await Promise.resolve(answered);
        },
      });
      const counted = toggle().textContent;
      await press(answer);
      // Confirm waits a moment as the dialog opens, so a click already on
      // its way confirms nothing.
      await act(async () => {
        vi.runOnlyPendingTimers();
        await Promise.resolve();
      });
      await settled();
      await press("Confirm");
      await act(async () => {
        vi.runOnlyPendingTimers();
        await Promise.resolve();
      });
      await settled();
      expect({
        counted,
        now: toggle().textContent,
        said: said().includes(words),
        card: card(),
        focus: document.activeElement?.getAttribute("href"),
      }).toStrictEqual({
        counted: "Runs11 thing waiting for you",
        now: "Runs",
        said: true,
        card: null,
        focus: "/workflows/wf-invoices/runs/run-1",
      });
    }
  );

  it("take a rejection once, however often it is pressed, and keep the wait with why when core refuses it", async () => {
    waiting = [wait];
    const reviews: boolean[] = [];
    const { promise: refusal, reject } = Promise.withResolvers<never>();
    await opened(1200, {
      review: async (_id: string, answer: { approved: boolean }) => {
        reviews.push(answer.approved);
        return await refusal;
      },
      get: async () => await Promise.resolve(wait),
    });
    await act(async () => {
      button("Decline").click();
      await Promise.resolve();
    });
    // Pressed again while the first is under way.
    await act(async () => {
      button("Decline").click();
      await Promise.resolve();
    });
    await act(async () => {
      reject(decisionErrors.create("decision.forbidden"));
      await Promise.resolve();
    });
    await settled();
    expect({
      reviews,
      why: card()?.querySelector('[role="alert"]')?.textContent,
      kept: card()?.textContent.includes("Pay Globex") === true,
      counted: toggle().textContent,
      said: said().includes("Declined"),
    }).toStrictEqual({
      reviews: [false],
      why: "You aren't one of the people asked to answer this.",
      kept: true,
      counted: "Runs11 thing waiting for you",
      said: false,
    });
  });
});
