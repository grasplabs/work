// @vitest-environment happy-dom
import { decisionErrors } from "@grasp-os/shared/decisions";
import type { DecisionPage, DecisionView } from "@grasp-os/shared/decisions";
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

import { onceMoreIfDropped } from "../core/core-connection.ts";
import type { Repeat } from "../core/core-connection.ts";
import { CoreDroppedError } from "../core/core-dropped-error.ts";
import type { Loaded } from "../core/load-from-core.tsx";
import { PageWithPanel } from "../frame/page-panel.tsx";
import { WorkflowRunsPanel } from "./runs-panel.tsx";
import { pageOf } from "./test-waiting.ts";
import { WorkflowMenu } from "./workflow-menu.tsx";

// A workflow's runs beside its canvas, as the frame seats them, with the
// workflow menu that shows and hides them and says how many answers wait:
// open beside the canvas for readers where the card has room, on request
// for builders who need the room for editing, never laid over it
// unasked where it hasn't (a phone, or beside the docked chat), and there
// Recent runs opens them in a sheet. The menu shows a check while it
// does, however it went (the sheet closed, the card narrowed, All runs
// opened), and All runs leaves what the person chose for a wide card as it
// was. A wait answered in it, against core's decisions faked as core
// answers them, is said to a screen reader, its card goes at once, and
// focus that went with it goes on in the panel once the page is read
// again: to its heading when nothing in it is left to use, beside the
// canvas as in the sheet, and nowhere when the person moved on meanwhile.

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
  source: "person",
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

/** What the page reads of core: the waits on the reader, as core lists them now, or how that read failed. */
let waiting: DecisionView[] = [];
let waitingUnread:
  | Exclude<Loaded<DecisionPage>, { state: "ready" }>
  | undefined;

/** Why core can't be reached, while it can't. */
let outOfReach: Error | undefined;

/** Whether the reader builds the workflow, who has All runs. */
let builds = false;

/** The workflow's runs the reader sees. */
let listed: WorkflowResourceRun[] = [];

/** What the page's read of core waits on, when a test holds it. */
let reading: Promise<unknown> | undefined;

/** The router the page is open in. */
let opening: AnyRouter | undefined;

/** The workflow's page, as its route lays it: on its canvas the workflow menu in its bar and the runs in its panel; Runs and tests as its view. */
const WorkflowPage = ({
  view,
  decisions,
}: {
  view: string | undefined;
  decisions: Loaded<DecisionPage>;
}) => {
  if (view === "runs") {
    return <p>Runs and tests</p>;
  }
  return (
    <>
      <WorkflowMenu
        workflow="wf-invoices"
        name="Invoices"
        view={undefined}
        admin={false}
        builder={builds}
        paused={false}
        blocked={null}
        waiting={decisions.state === "ready" ? decisions.data.total : 0}
      />
      <p>The canvas</p>
      <WorkflowRunsPanel
        builder={builds}
        decisions={decisions}
        failure={undefined}
        names={{ people: new Map([["ada", "Ada"]]), me: "max" }}
        onAllRuns={() => {
          void opening?.navigate({
            to: "/workflows/$workflow",
            params: { workflow: "wf-invoices" },
            search: { view: "runs" },
          });
        }}
        onRetry={() => {
          // Nothing failed here.
        }}
        runs={{ state: "ready", data: listed }}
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

/** The card made `width` across in a window `across`: as wide unless a chat docked beside the card narrows it. */
const cardOf = (width: number, across = width) => {
  vi.stubGlobal("innerWidth", across);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
    DOMRect.fromRect({ width, height: 800 })
  );
};

/** The card made `width` across under the drawn page, in a window `across`. */
const resizedTo = async (width: number, across?: number): Promise<void> => {
  cardOf(width, across);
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
      action: (session: { decisions: typeof decisions }) => Promise<T>,
      _signal?: AbortSignal,
      repeat: Repeat = {}
    ): Promise<T> => {
      if (outOfReach !== undefined) {
        throw outOfReach;
      }
      // A call that drops is made again as the connection makes it.
      return await onceMoreIfDropped(
        async () => await action({ decisions }),
        repeat
      );
    },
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
    loader: async () => {
      await reading;
      const read: Loaded<DecisionPage> = waitingUnread ?? {
        state: "ready",
        data: pageOf(waiting),
      };
      return { decisions: read };
    },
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

/** The button whose words are `label`, from its start. */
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
    // A press takes focus to the button first, as a browser's does.
    button(label).focus();
    button(label).click();
    await Promise.resolve();
  });
  await settled();
};

/** What the panel says went wrong, in its own words. */
const alerts = (): (string | null)[] =>
  [...document.querySelectorAll('aside[aria-label="Runs"] [role="alert"]')].map(
    (alert) => alert.textContent
  );

/** The menu's count stays in the bar even when the panel is in a sheet. */
const toggle = (): HTMLButtonElement => {
  const menu = document.querySelector<HTMLButtonElement>(
    'button[aria-label^="Workflow menu"]'
  );
  if (menu === null) {
    throw new Error("No workflow menu");
  }
  return menu;
};

const toggleRuns = async (): Promise<string | null> => {
  await act(async () => {
    toggle().focus();
    toggle().click();
    await Promise.resolve();
  });
  await settled();
  const item = document.querySelector<HTMLElement>('[role="menuitemcheckbox"]');
  if (item === null || !item.textContent.includes("Recent runs")) {
    throw new Error("No Recent runs in the workflow menu");
  }
  const checked = item.getAttribute("aria-checked");
  await act(async () => {
    item.click();
    await Promise.resolve();
  });
  await settled();
  return checked;
};

/** Where the runs stand: beside the canvas, in the card in its place, in a sheet over it, or nowhere in reach, gone or on their way out. */
const seen = () => {
  const runs = document.querySelector('aside[aria-label="Runs"]');
  if (runs === null || runs.closest("[inert]") !== null) {
    return "none";
  }
  if (runs.closest('[data-slot="app-shell-page-panel"]') !== null) {
    return "beside";
  }
  return runs.closest('[data-slot="app-shell-page-in-card"]') === null
    ? "sheet"
    : "card";
};

/** What the page's live regions have said: the design kit's pair, which `announce` speaks through. */
const said = (): string =>
  [...document.querySelectorAll("[data-ui-sdk-announcer]")]
    .map((region) => region.textContent.trim())
    .join(" ");

/** Core's decisions, taking `answer` to the wait as core does: asked to confirm it, then recorded as `status` by Max. */
const answering = (status: "approved" | "rejected") => {
  const answered: DecisionView = {
    ...wait,
    status,
    decided: { by: { userId: "max", name: "Max" }, at: wait.expiresAt },
  };
  return {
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
  };
};

/** Lets the pauses that started run out: the confirm dialog's, and the one after an answer. */
const paused = async (): Promise<void> => {
  await act(async () => {
    vi.runOnlyPendingTimers();
    await Promise.resolve();
  });
  await settled();
};

/** Gives `answer` to the wait on its card and confirms it, as the person does. */
const answer = async (given: "Approve" | "Decline"): Promise<void> => {
  await press(given);
  // Confirm waits a moment as the dialog opens, so a click already on its
  // way confirms nothing.
  await paused();
  await press("Confirm");
};

/** The element with focus: its name, and whether it is in the runs, and in their sheet. */
const focused = () => {
  const active = document.activeElement;
  return {
    tag: active?.tagName.toLowerCase(),
    words: active?.textContent.trim(),
    inRuns: active?.closest('aside[aria-label="Runs"]') !== null,
    inSheet: active?.closest('[role="dialog"]') !== null,
  };
};

/** The panel's card for the wait, while it shows: the innermost part that asks it. */
const card = (): Element | null =>
  [...document.querySelectorAll('aside[aria-label="Runs"] section')].findLast(
    (part) => part.textContent.includes(wait.description)
  ) ?? null;

/** The headings of the cards that wait, in the panel. */
const waitingCards = (): string[] =>
  [...document.querySelectorAll('aside[aria-label="Runs"] h4')].map(
    (heading) => heading.textContent
  );

/** `count` waits on the reader, each its own. */
const waitsOf = (count: number): DecisionView[] =>
  Array.from({ length: count }, (_, index) => ({
    ...wait,
    id: `decision-${index + 1}`,
    description: `Pay supplier ${index + 1}?`,
  }));

/** Core's decisions past the first page, as it lists them when asked. */
const paging = {
  waiting: async (_workflow: string, _run?: string, cursor?: string) =>
    await Promise.resolve(pageOf(waiting, cursor)),
};

/** The page read again, as when core tells it something changed. */
const refreshed = async (): Promise<void> => {
  await act(async () => {
    await opening?.invalidate({ sync: true });
  });
  await settled();
};

/** What the panel shows of what waits: its headings, how many cards, what went wrong, and the way to more. */
const waitingShown = () => ({
  sections: [...document.querySelectorAll('aside[aria-label="Runs"] h3')]
    .map((heading) => heading.textContent)
    .filter((words) => words === "Waiting for you").length,
  cards: waitingCards().length,
  alerts: alerts(),
  ways: [...document.querySelectorAll('aside[aria-label="Runs"] button')]
    .map((each) => each.textContent.trim())
    .filter((words) => words === "Show more" || words === "Try again"),
});

/** What the menu, opened on a phone, names and leads to. */
const menuItems = async () => {
  await opened(390);
  await act(async () => {
    toggle().click();
    await Promise.resolve();
  });
  await settled();
  const menu = document.querySelector('[role="menu"]');
  return {
    named: menu?.textContent.includes("Invoices"),
    links: [...(menu?.querySelectorAll("a") ?? [])].map((link) => [
      link.textContent.trim(),
      link.getAttribute("href"),
    ]),
  };
};

describe("a workflow's runs beside its canvas", () => {
  beforeEach(() => {
    vi.stubGlobal("ResizeObserver", Watching);
    waiting = [];
    waitingUnread = undefined;
    outOfReach = undefined;
    builds = false;
    listed = [ran];
    reading = undefined;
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

  it("stand beside the canvas where the card has room, each run a link to its page, and Recent runs hides and shows them", async () => {
    await opened(1200);
    const first = seen();
    const link = document
      .querySelector('aside[aria-label="Runs"] a')
      ?.getAttribute("href");
    const checked = await toggleRuns();
    const hidden = seen();
    const unchecked = await toggleRuns();
    expect({
      first,
      link,
      checked,
      hidden,
      unchecked,
      again: seen(),
    }).toStrictEqual({
      checked: "true",
      unchecked: "false",
      first: "beside",
      link: "/workflows/wf-invoices/runs/run-1",
      hidden: "none",
      again: "beside",
    });
  });

  it("say to a reader without any that only their own show, and to a builder that tests show in Flow", async () => {
    listed = [];
    await opened(1200);
    const own = document.querySelector('aside[aria-label="Runs"]')?.textContent;
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    builds = true;
    await opened(1200);
    await toggleRuns();
    const live = document.querySelector(
      'aside[aria-label="Runs"]'
    )?.textContent;

    expect(own).toContain(
      "You haven't run it yetOnly your own runs show here."
    );
    expect(live).toContain(
      "No live runs yetEach run of the published workflow shows here. Tests use sample answers and show their results in Flow."
    );
  });

  it("never cover the canvas unasked where the card is narrow: Runs opens them in a sheet, and Escape closes it", async () => {
    await opened(390);
    const first = seen();
    await toggleRuns();
    const asked = seen();
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await Promise.resolve();
    });
    await settled();
    expect({ first, asked, closed: seen() }).toStrictEqual({
      first: "none",
      asked: "sheet",
      closed: "none",
    });
  });

  it("say they are closed as a chat docks beside the canvas, and Recent runs opens them in the card in its place, closed by the frame's close", async () => {
    await opened(1200);
    const wide = seen();
    await resizedTo(766, 1440);
    const docked = seen();
    await toggleRuns();
    const asked = seen();
    await act(async () => {
      document
        .querySelector<HTMLButtonElement>(
          '[data-slot="app-shell-page-in-card"] button[aria-label="Close"]'
        )
        ?.click();
      await Promise.resolve();
    });
    await settled();
    expect({
      wide,
      docked,
      asked,
      closed: seen(),
      menu: document.activeElement === toggle(),
    }).toStrictEqual({
      wide: "beside",
      docked: "none",
      asked: "card",
      closed: "none",
      menu: true,
    });
  });

  it("say they are closed once the card narrows under them, and Recent runs opens them in a sheet", async () => {
    await opened(1200);
    await toggleRuns();
    await toggleRuns();
    const reopened = seen();
    await resizedTo(390);
    const narrowed = seen();
    await toggleRuns();
    expect({ reopened, narrowed, asked: seen() }).toStrictEqual({
      reopened: "beside",
      narrowed: "none",
      asked: "sheet",
    });
  });

  it("share their menu with the workflow's name and, for a builder alone, Share, apart from Publish", async () => {
    builds = true;
    const builder = await menuItems();
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    builds = false;

    expect({ builder, reader: await menuItems() }).toStrictEqual({
      builder: {
        named: true,
        links: [["Share", "/workflows/wf-invoices?section=sharing"]],
      },
      reader: {
        named: true,
        links: [["Settings", "/workflows/wf-invoices?view=settings"]],
      },
    });
  });

  it("go with their sheet as a builder opens All runs, and say so back on the canvas, where Recent runs opens them again", async () => {
    builds = true;
    await opened(390);
    await toggleRuns();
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
    await toggleRuns();
    expect({ away, back, asked: seen() }).toStrictEqual({
      away: { view: true, sheet: false },
      back: "none",
      asked: "sheet",
    });
  });

  it("go from the card in the canvas's place as a builder opens All runs there, focus left where the press put it", async () => {
    builds = true;
    await opened(1200);
    await resizedTo(766, 1440);
    await toggleRuns();
    const asked = seen();
    await press("All runs");
    expect({
      asked,
      view: document.body.textContent.includes("Runs and tests"),
      after: seen(),
      menu:
        document.activeElement
          ?.getAttribute("aria-label")
          ?.startsWith("Workflow menu") === true,
    }).toStrictEqual({ asked: "card", view: true, after: "none", menu: false });
  });

  it("leave the wider canvas to a builder returning from All runs until they ask for Recent runs", async () => {
    builds = true;
    await opened(390);
    await toggleRuns();
    await press("All runs");
    await act(async () => {
      await opening?.navigate({
        to: "/workflows/$workflow",
        params: { workflow: "wf-invoices" },
      });
    });
    await settled();
    await resizedTo(1200);
    const wider = seen();
    const checked = await toggleRuns();
    expect({ wider, checked, asked: seen() }).toStrictEqual({
      wider: "none",
      checked: "false",
      asked: "beside",
    });
  });

  it.each([
    ["Approve", "approved", "Approved by Max"],
    ["Decline", "rejected", "Declined by Max"],
  ] as const)(
    "take the answer %s to a wait: the menu counts it, the answer is said, the card goes and focus goes on to the runs",
    async (given, status, words) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      waiting = [wait];
      await opened(1200, answering(status));
      const counted = toggle().getAttribute("aria-label");
      expect(toggle().textContent).toContain("1");
      await answer(given);
      await paused();
      expect({
        counted,
        now: toggle().getAttribute("aria-label"),
        said: said().includes(words),
        card: card(),
        focus: document.activeElement?.getAttribute("href"),
      }).toStrictEqual({
        counted: "Workflow menu, 1 thing waiting for you",
        now: "Workflow menu",
        said: true,
        card: null,
        focus: "/workflows/wf-invoices/runs/run-1",
      });
    }
  );

  it.each([
    ["beside the canvas", 1200, false],
    ["in their sheet", 390, true],
  ] as const)(
    "take a reader's last answer %s with no runs of theirs yet, and focus goes on to the panel's heading",
    async (_where, width, sheet) => {
      vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
      waiting = [wait];
      listed = [];
      await opened(width, answering("approved"));
      if (sheet) {
        await toggleRuns();
      }
      await answer("Approve");
      await paused();
      expect({ card: card(), focus: focused() }).toStrictEqual({
        card: null,
        focus: { tag: "h2", words: "Runs", inRuns: true, inSheet: sheet },
      });
    }
  );

  it("take focus on to the runs as the answered card goes, before the page is read again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    waiting = [wait];
    await opened(1200, answering("approved"));
    const { promise: read, resolve } = Promise.withResolvers<null>();
    reading = read;
    await answer("Approve");
    const whileRead = {
      card: card(),
      focus: document.activeElement?.getAttribute("href"),
    };
    await act(async () => {
      resolve(null);
      await Promise.resolve();
    });
    await paused();
    expect({
      whileRead,
      read: document.activeElement?.getAttribute("href"),
    }).toStrictEqual({
      whileRead: { card: null, focus: "/workflows/wf-invoices/runs/run-1" },
      read: "/workflows/wf-invoices/runs/run-1",
    });
  });

  it("take the answer off its card at once, and leave focus where the person put it while the page is read again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    waiting = [wait];
    await opened(1200, answering("approved"));
    const { promise: read, resolve } = Promise.withResolvers<null>();
    reading = read;
    await answer("Approve");
    const whileRead = card();
    // The person goes on to the workflow menu before the page is read again.
    const menu = toggle();
    await act(async () => {
      menu.focus();
      await Promise.resolve();
    });
    await act(async () => {
      resolve(null);
      await Promise.resolve();
    });
    await paused();
    expect({
      whileRead,
      card: card(),
      focus: document.activeElement === menu,
      name: menu.getAttribute("aria-label"),
    }).toStrictEqual({
      whileRead: null,
      card: null,
      focus: true,
      name: "Workflow menu",
    });
  });

  it("leave focus where the person put it when the page can't be read again after an answer, and say so with Try again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    waiting = [wait];
    await opened(1200, answering("approved"));
    if (opening === undefined) {
      throw new Error("Not opened");
    }
    const { promise: read, reject } = Promise.withResolvers<never>();
    vi.spyOn(opening, "invalidate").mockReturnValue(read);
    await answer("Approve");
    // The person goes on to the workflow menu before the read fails.
    await act(async () => {
      toggle().focus();
      await Promise.resolve();
    });
    await act(async () => {
      reject(new Error("Grasp can't be reached"));
      await Promise.resolve();
    });
    await paused();
    expect({
      card: card(),
      alert: alerts(),
      focus: document.activeElement === toggle(),
    }).toStrictEqual({
      card: null,
      alert: ["Grasp can't be reached"],
      focus: true,
    });
  });

  it("take the first of two answers, and focus goes on to the next card's comment box while its answers wait a moment", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const next: DecisionView = {
      ...wait,
      id: "decision-2",
      description: "Pay Initech the 200 it asked for?",
      revision: "revision-2",
    };
    waiting = [wait, next];
    const decisions = answering("approved");
    await opened(1200, {
      ...decisions,
      answer: async () => {
        const answered = await decisions.answer();
        // The other still waits.
        waiting = [next];
        return answered;
      },
    });
    const before = waitingCards();
    // The person starts a comment on the second before answering the first.
    const comment = [...document.querySelectorAll("button")].findLast(
      (each) => each.textContent.trim() === "Add a comment"
    );
    if (comment === undefined) {
      throw new TypeError("No Add a comment button");
    }
    await act(async () => {
      comment.focus();
      comment.click();
      await Promise.resolve();
    });
    await settled();
    await answer("Approve");
    const landed = {
      tag: document.activeElement?.tagName.toLowerCase(),
      card: document.activeElement?.closest("section")?.querySelector("h4")
        ?.textContent,
    };
    await paused();
    expect({ before, after: waitingCards(), landed }).toStrictEqual({
      before: [wait.description, next.description],
      after: [next.description],
      landed: { tag: "textarea", card: next.description },
    });
  });

  it("take an answer whose page can't be read again, say the panel may be behind with Try again, and read it again on Try again", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    waiting = [wait];
    await opened(1200, answering("approved"));
    const unhandled: unknown[] = [];
    const heard = (reason: unknown): void => {
      unhandled.push(reason);
    };
    process.on("unhandledRejection", heard);
    if (opening === undefined) {
      throw new Error("Not opened");
    }
    const failing = vi
      .spyOn(opening, "invalidate")
      .mockRejectedValue(new Error("Grasp can't be reached"));
    await answer("Approve");
    await paused();
    process.off("unhandledRejection", heard);
    const behind = {
      card: card(),
      alert: alerts(),
      focus: document.activeElement?.textContent.trim(),
      unhandled,
    };
    // Core is back: Try again reads the page again.
    failing.mockRestore();
    await press("Try again");
    expect({ behind, after: { card: card(), alert: alerts() } }).toStrictEqual({
      behind: {
        card: null,
        alert: ["Grasp can't be reached"],
        // The first thing in the panel to use: what reads it again.
        focus: "Try again",
        unhandled: [],
      },
      after: { card: null, alert: [] },
    });
  });

  it("say what waits didn't load where it shows, not that nothing waits, and the menu counts none", async () => {
    waitingUnread = { state: "refused", message: "Grasp can't be reached." };
    await opened(1200);
    const section = [
      ...document.querySelectorAll('aside[aria-label="Runs"] h3'),
    ].map((heading) => heading.textContent);
    expect({
      section,
      alert: alerts(),
      counted: toggle().getAttribute("aria-label"),
    }).toStrictEqual({
      section: ["Waiting for you", "This page didn't load", "Recent runs"],
      alert: ["Grasp can't be reached."],
      counted: "Workflow menu",
    });
  });

  it("never call what waits all of it when another came and the rest couldn't be read again, and read every one on Try again", async () => {
    waiting = waitsOf(51);
    await opened(1200, paging);
    await press("Show more");
    const all = waitingShown();
    waiting = waitsOf(52);
    outOfReach = new Error("Grasp can't be reached");
    await refreshed();
    const behind = waitingShown();
    outOfReach = undefined;
    await press("Try again");
    expect({ all, behind, again: waitingShown() }).toStrictEqual({
      all: { sections: 1, cards: 51, alerts: [], ways: [] },
      behind: {
        sections: 1,
        cards: 51,
        alerts: ["Grasp can't be reached"],
        ways: ["Try again"],
      },
      again: { sections: 1, cards: 52, alerts: [], ways: [] },
    });
  });

  it("drop the pages after the first once one page holds all that waits, or it couldn't be read, without asking core", async () => {
    waiting = waitsOf(51);
    await opened(1200, paging);
    await press("Show more");
    // Core is out of reach of every read but the page's own.
    outOfReach = new Error("Grasp can't be reached");
    waiting = waitsOf(2);
    await refreshed();
    const fewer = waitingShown();
    outOfReach = undefined;
    waiting = waitsOf(51);
    await refreshed();
    await press("Show more");
    const more = waitingShown();
    outOfReach = new Error("Grasp can't be reached");
    waitingUnread = { state: "refused", message: "What waits wasn't read" };
    await refreshed();
    expect({ fewer, more, unread: waitingShown() }).toStrictEqual({
      fewer: { sections: 1, cards: 2, alerts: [], ways: [] },
      more: { sections: 1, cards: 51, alerts: [], ways: [] },
      unread: {
        sections: 1,
        cards: 0,
        alerts: ["What waits wasn't read"],
        ways: [],
      },
    });
  });

  it("show the page asked for as the last read of it found it, whatever earlier reads of it say after that", async () => {
    waiting = waitsOf(51);
    const reads: PromiseWithResolvers<DecisionPage>[] = [];
    await opened(1200, {
      waiting: async () => {
        const read = Promise.withResolvers<DecisionPage>();
        reads.push(read);
        return await read.promise;
      },
    });
    await press("Show more");
    waiting = waitsOf(52);
    await refreshed();
    waiting = waitsOf(53);
    await refreshed();
    const [asked, once, twice] = reads;
    // The last is on its way still, whatever an earlier one says meanwhile.
    asked?.reject(new Error("Too late"));
    await settled();
    const before = {
      ...waitingShown(),
      busy: button("Show more").getAttribute("aria-disabled"),
    };
    twice?.resolve(pageOf(waiting, "50"));
    await settled();
    const read = waitingShown();
    once?.resolve(pageOf(waitsOf(52), "50"));
    await settled();
    const last = { sections: 1, cards: 53, alerts: [], ways: [] };
    expect({
      reads: reads.length,
      before,
      read,
      after: waitingShown(),
    }).toStrictEqual({
      reads: 3,
      before: {
        sections: 1,
        cards: 50,
        alerts: [],
        ways: ["Show more"],
        busy: "true",
      },
      read: last,
      after: last,
    });
  });

  it("read the next page once more when the connection drops under it, saying nothing of it", async () => {
    waiting = waitsOf(51);
    let drops = 1;
    await opened(1200, {
      waiting: async (_workflow: string, _run?: string, cursor?: string) => {
        if (drops > 0) {
          drops -= 1;
          throw new CoreDroppedError(new Error("Socket closed"));
        }
        return await Promise.resolve(pageOf(waiting, cursor));
      },
    });
    await press("Show more");
    expect({ drops, ...waitingShown() }).toStrictEqual({
      drops: 0,
      sections: 1,
      cards: 51,
      alerts: [],
      ways: [],
    });
  });

  it("take a rejection once, however often it is pressed, and keep the wait with why when core refuses it", async () => {
    waiting = [wait];
    const reviews: boolean[] = [];
    const { promise: refusal, reject } = Promise.withResolvers<never>();
    await opened(1200, {
      review: async (_id: string, given: { approved: boolean }) => {
        reviews.push(given.approved);
        return await refusal;
      },
      get: async () => await Promise.resolve(wait),
    });
    await act(async () => {
      button("Decline").focus();
      button("Decline").click();
      await Promise.resolve();
    });
    // Pressed again while the first is under way.
    await act(async () => {
      button("Decline").focus();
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
      counted: toggle().getAttribute("aria-label"),
      said: said().includes("Declined"),
    }).toStrictEqual({
      reviews: [false],
      why: "You aren't one of the people asked to answer this.",
      kept: true,
      counted: "Workflow menu, 1 thing waiting for you",
      said: false,
    });
  });
});
