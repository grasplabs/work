// @vitest-environment happy-dom
import { brainErrors } from "@grasp-os/shared/brain";
import type { ChatQuestion } from "@grasp-os/shared/chat";
import type {
  AssessableRun,
  AssessableRunsPage,
  AssessmentWithdrawal,
  Opportunity,
  OpportunityDismissal,
  OpportunityLink,
  OpportunityRestore,
  RunAssessment,
  VersionOutcome,
  VersionTracking,
  WorkflowOutcome,
  WorkflowProposal,
} from "@grasp-os/shared/opportunities";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { durations } from "@grasp-os/ui/lib/tokens.values";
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
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";

import { forgetActiveChats } from "../chat/active-chat.ts";
import { GlobalChatProvider } from "../chat/global-chat.tsx";
import {
  CoreDroppedError,
  droppedChangeText,
} from "../core/core-dropped-error.ts";
import { formatDate, formatDateTime } from "../format.ts";
import { PageWithPanel } from "../frame/page-panel.tsx";
import { Route } from "../routes/_shell.brain.opportunities.tsx";
import { Route as brainRoute } from "../routes/_shell.brain.tsx";
import { untilShown } from "../testing/test-dom.ts";
import { wordsOf } from "../testing/test-words.ts";
import { buildBrain } from "./brain.ts";
import { testWorkspace } from "./test-workspace.ts";

// The admin's Opportunities page, against core's `opportunities` as the
// page reaches it over RPC, faked: one-line rows with team and weekly
// savings, pill filters and search, full evidence in the page's side panel,
// workflow and App opportunities starting a chat directly via `useNewChat`,
// skills opening Brain › Skills, covered changes opening their App, and
// unstartable rows staying focusable with a tooltip saying why.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

await Promise.all([
  Route.options.component?.preload?.(),
  brainRoute.options.component?.preload?.(),
]);

let root: Root | undefined;

/** Lets every pending call settle. */
const settle = async (): Promise<void> => {
  await act(async () => {
    for (let tick = 0; tick < 12; tick += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one tick after another
      await Promise.resolve();
    }
  });
};

/** The routine `id` proposed as `form`, named `name`. */
const proposed = (
  id: number,
  name: string,
  form: Opportunity["form"],
  hoursPerWeek: number | null,
  extra: Partial<Opportunity> = {}
): Opportunity => ({
  routine: `work-${id}`,
  evidence: `drawing-${id}`,
  name,
  team: `team-${id}`,
  teamName: "Operations",
  steps: ["Read it", "Do it"],
  casesPerWeek: 10,
  hoursPerWeek,
  basis: "described",
  seen: null,
  differs: null,
  form,
  covers: null,
  setup: [],
  personApproves: [],
  dismissed: false,
  ...extra,
});

/** A tracked version's figures, none run yet unless `extra` says so. */
const versionFigures = (
  version: number,
  label: string,
  extra: Partial<VersionOutcome> = {}
): VersionOutcome => ({
  version,
  label,
  since: "2026-12-01T10:00:00Z",
  runs: 0,
  completed: 0,
  failed: 0,
  reviewed: 0,
  assessed: 0,
  useful: 0,
  timed: 0,
  savedMinutes: null,
  ...extra,
});

/** The month end workflow as linked to routine 1 at version 26.12.3. */
const linkedOutcome = (
  extra: Partial<WorkflowOutcome> = {}
): WorkflowOutcome => ({
  workflowId: "month",
  linkedAt: "2026-12-01T10:00:00Z",
  name: "monthly",
  title: "Month end",
  baseline: {
    casesPerWeek: 12,
    hoursPerWeek: 7.5,
    casesRange: { low: 8, high: 16, between: "weeks" },
  },
  linked: versionFigures(3, "26.12.3"),
  improved: null,
  trackable: null,
  ...extra,
});

/** A completed run of version 3, assessed as `assessment` says. */
const finishedRun = (
  id: string,
  assessment: AssessableRun["assessment"] = null
): AssessableRun => ({
  id,
  version: 3,
  status: "completed",
  startedAt: "2026-12-02T10:00:00Z",
  assessment,
});

/** Three completed runs, the first assessed as `assessment` says. */
const threeRuns = (assessment: AssessableRun["assessment"]) => [
  finishedRun("run-1", assessment),
  finishedRun("run-2"),
  finishedRun("run-3"),
];

/**
 * What core's fake waits on before it answers (`passed`): nothing, until
 * `hold` holds it up to the release it returns.
 */
const gate = () => {
  let open: Promise<unknown> = Promise.resolve();
  return {
    passed: async (): Promise<void> => {
      await open;
    },
    hold: () => {
      const held = Promise.withResolvers<boolean>();
      open = held.promise;
      return () => {
        open = Promise.resolve();
        act(() => {
          held.resolve(true);
        });
      };
    },
  };
};

/**
 * Shows the page, under the Brain and `PageWithPanel`, on a faked core
 * listing `listed` and recording calls, sent chats and Brain reads.
 */
const shown = async (
  listed:
    | Opportunity[]
    | Promise<Opportunity[]>
    | (() => Opportunity[] | Promise<Opportunity[]>),
  onChange: (routine: string, hide: boolean) => void = () => {
    // Core keeps nothing else here.
  },
  start = "/brain/opportunities",
  models: Promise<string[]> = Promise.resolve(["openai/gpt-5"]),
  staff = false
) => {
  const calls: string[] = [];
  const linked: OpportunityLink[] = [];
  const dismissed: OpportunityDismissal[] = [];
  const restored: OpportunityRestore[] = [];
  const changes: (RunAssessment | AssessmentWithdrawal | VersionTracking)[] =
    [];
  let measured: WorkflowOutcome | null = null;
  let finished: AssessableRun[] = [];
  let tokens = 0;
  // What core's answers to assessments, to pages of runs and to the
  // outcome wait on, and whether its outcome reads fail.
  const answers = gate();
  const pages = gate();
  const outcomes = gate();
  let outcomeFails = false;
  let dropsAnswer = false;
  const respond = () => {
    if (dropsAnswer) {
      // Core made the change; the connection dropped before its answer.
      dropsAnswer = false;
      throw new CoreDroppedError(new Error("Peer closed WebSocket: 1006"));
    }
  };
  /** Refuses a change made over a revision core no longer holds, as core does. */
  const holds = (runId: string, revision: string | null) => {
    const now = finished.find(({ id }) => id === runId)?.assessment;
    if ((now?.revision ?? null) !== revision) {
      throw brainErrors.create("brain.outcome_changed");
    }
  };
  const opportunities = {
    workflowOutcome: async ({ routine }: WorkflowProposal) => {
      calls.push(`outcome ${routine}`);
      await outcomes.passed();
      if (outcomeFails) {
        throw new Error("The outcome couldn't be read.");
      }
      return measured;
    },
    assessableRuns: async ({ after }: AssessableRunsPage) => {
      calls.push(`runs after ${after ?? "none"}`);
      await pages.passed();
      // Two a page, after the run `after` names.
      const from = finished.findIndex(({ id }) => id === after) + 1;
      const runs = finished.slice(from, from + 2);
      return {
        runs,
        next: from + 2 < finished.length ? (runs.at(-1)?.id ?? null) : null,
      };
    },
    assessRun: async (assessment: RunAssessment) => {
      changes.push(assessment);
      await answers.passed();
      const { runId, revision, useful, minutes } = assessment;
      holds(runId, revision);
      tokens += 1;
      const token = `rev-${String(tokens)}`;
      finished = finished.map((run) =>
        run.id === runId
          ? { ...run, assessment: { revision: token, useful, minutes } }
          : run
      );
      respond();
    },
    withdrawAssessment: async (withdrawal: AssessmentWithdrawal) => {
      changes.push(withdrawal);
      await answers.passed();
      holds(withdrawal.runId, withdrawal.revision);
      finished = finished.map((run) =>
        run.id === withdrawal.runId ? { ...run, assessment: null } : run
      );
    },
    trackVersion: async (tracking: VersionTracking) => {
      changes.push(tracking);
      await answers.passed();
      if (measured !== null) {
        measured = {
          ...measured,
          improved: versionFigures(4, "26.12.4"),
          trackable: null,
        };
      }
      respond();
    },
    linkWorkflow: async (link: OpportunityLink) => {
      linked.push(link);
      measured = linkedOutcome();
      await Promise.resolve();
      if (link.workflowId === "other") {
        // Another admin already linked the workflow with the same title.
        throw brainErrors.create("brain.opportunity_changed");
      }
    },
    list: async () => {
      await Promise.resolve();
      calls.push("list");
      return typeof listed === "function" ? await listed() : await listed;
    },
    dismiss: async (decision: OpportunityDismissal) => {
      dismissed.push(decision);
      const { routine, reason } = decision;
      calls.push(`${reason ?? "dismiss"} ${routine}`);
      onChange(routine, true);
      await Promise.resolve();
      return { id: "decision", reason: reason ?? null };
    },
    restore: async (reference: OpportunityRestore) => {
      restored.push(reference);
      const { routine } = reference;
      calls.push(`restore ${routine}`);
      onChange(routine, false);
      await Promise.resolve();
    },
  };
  const sent: { id: string; question: ChatQuestion }[] = [];
  const session = {
    opportunities,
    workflowResources: {
      list: async () => {
        await Promise.resolve();
        return [
          {
            id: "draft",
            name: "unfinished",
            title: null,
            currentVersion: null,
            liveLabel: null,
          },
          {
            id: "month",
            name: "monthly",
            title: "Month end",
            currentVersion: 3,
            liveLabel: "26.12.3",
          },
          {
            id: "other",
            name: "other-monthly",
            title: "Month end",
            currentVersion: 3,
            liveLabel: "26.12.3",
          },
        ];
      },
    },
    chats: {
      offered: async () => ({ models: await models, efforts: {} }),
      send: async (id: string, question: ChatQuestion) => {
        sent.push({ id, question });
        await Promise.resolve();
      },
      watch: async () => await Promise.withResolvers<never>().promise,
      summary: async () => await Promise.withResolvers<never>().promise,
    },
  };
  const core = {
    withSession: async <T,>(
      action: (current: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
    connected: false,
    onConnected: () => () => {
      // Nothing to stop listening to.
    },
  };
  let brainReads = 0;
  const top = createRootRoute({
    component: () => (
      <SidebarProvider>
        <PageWithPanel>
          <Outlet />
        </PageWithPanel>
      </SidebarProvider>
    ),
  });
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { userId: "me", role: "admin", staff } }),
    component: () => (
      <GlobalChatProvider>
        <Outlet />
      </GlobalChatProvider>
    ),
  });
  const workspace = testWorkspace();
  const brainAt = {
    path: "brain",
    getParentRoute: () => shell,
    loader: () => {
      brainReads += 1;
      return {
        state: "ready" as const,
        data: { workspace, brain: buildBrain(workspace) },
      };
    },
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const brainPlaced = brainAt as Parameters<typeof brainRoute.update>[0];
  const brain = brainRoute.update(brainPlaced);
  const place = (
    path: string,
    getParentRoute: () => typeof shell | typeof brain
  ) =>
    // SAFETY: places in the tree, as routeTree.gen.ts gives each route.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    ({ path, getParentRoute }) as never;
  const page = Route.update(place("opportunities", () => brain));
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([
        createRoute({
          getParentRoute: () => shell,
          path: "/chats/$chatId",
          component: () => <p data-page="Chat">Chat</p>,
        }),
        createRoute({
          getParentRoute: () => shell,
          path: "/apps/$app",
          component: () => <p data-page="App">App</p>,
        }),
        createRoute({
          getParentRoute: () => shell,
          path: "/connectors",
          component: () => <p data-page="Connectors">Connectors</p>,
        }),
        brain.addChildren([
          page,
          createRoute({
            getParentRoute: () => brain,
            path: "skills",
            component: () => <p data-page="Skills">Skills</p>,
          }),
        ]),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [start] }),
    context: { core },
    defaultPendingMs: 0,
    defaultPendingMinMs: 0,
  });
  const host = document.createElement("div");
  document.body.append(host);
  act(() => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
  });
  let loaded: Promise<void> = Promise.resolve();
  act(() => {
    loaded = router.load();
  });
  await (listed instanceof Promise
    ? untilShown('[aria-busy="true"]')
    : act(async () => {
        await loaded;
      }));
  const readAgain = async (): Promise<boolean> => {
    const resolved = Promise.withResolvers<boolean>();
    const stop = router.subscribe("onResolved", () => {
      stop();
      resolved.resolve(true);
    });
    return await resolved.promise;
  };
  return {
    calls,
    dismissed,
    restored,
    linked,
    changes,
    recordRuns: () => {
      if (measured !== null) {
        measured = {
          ...measured,
          linked: {
            ...measured.linked,
            runs: 8,
            completed: 6,
            failed: 1,
            reviewed: 2,
          },
        };
      }
    },
    /** Holds core's answer to the next changes until the returned release. */
    holdAnswers: answers.hold,
    /** Drops the connection under the next assessment or tracking request, after core made it. */
    dropAnswer: () => {
      dropsAnswer = true;
    },
    /** Holds core's next pages of runs until the returned release. */
    holdPages: pages.hold,
    /** Holds core's next outcome reads until the returned release. */
    holdOutcomes: outcomes.hold,
    /** Whether core's outcome reads fail from now on. */
    failOutcomes: (fails: boolean) => {
      outcomeFails = fails;
    },
    /** What core reads of the linked workflow and its finished runs from now on. */
    measure: (outcome: WorkflowOutcome, runs: AssessableRun[] = []) => {
      measured = outcome;
      finished = runs;
    },
    sent,
    router,
    loaded,
    readAgain,
    brainReads: () => brainReads,
  };
};

const openTooltip = (): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>('[role="tooltip"]')].find(
    (each) => !each.hasAttribute("hidden") && each.dataset.open !== undefined
  );

const descriptionOf = (element: HTMLElement): string =>
  (element.getAttribute("aria-describedby") ?? "")
    .split(" ")
    .filter((id) => id !== "")
    .map(
      (id) => document.querySelector(`#${CSS.escape(id)}`)?.textContent ?? ""
    )
    .join(" ");

/** The button whose visible words match `words`. */
const button = (words: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => wordsOf(each) === words
  );

/** The button or link whose `aria-label` matches `label`. */
const controlNamed = (label: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("button, a")].find(
    (each) => each.getAttribute("aria-label") === label
  );

/** Presses the button saying `words`. */
const press = (words: string): void => {
  act(() => {
    button(words)?.click();
  });
};

/** Presses the row press button whose text starts with `title`. */
const openRowNamed = (title: string): void => {
  const row = [
    ...document.querySelectorAll<HTMLButtonElement>("[data-row-press]"),
  ].find((each) => each.textContent.includes(title));
  act(() => {
    row?.click();
  });
};

/** The visible opportunity row titles, in order. */
const rowTitles = (): string[] =>
  [...document.querySelectorAll<HTMLButtonElement>("[data-row-press]")].map(
    (each) => each.firstElementChild?.firstElementChild?.textContent ?? ""
  );

/** The open side panel element, if any: none as it closes, on its way out. */
const sidePanel = (): HTMLElement | null => {
  const panel = document.querySelector<HTMLElement>('[data-slot="side-panel"]');
  return panel?.closest("[inert]") === null ? panel : null;
};

/** Whether run `id`'s form is open in the side panel, and says why a change was refused. */
const runShown = (id: string) => {
  const part = sidePanel()?.querySelector(`a[href$="/runs/${id}"]`)
    ?.parentElement?.parentElement;
  return {
    form:
      (part?.querySelector('[aria-label="Was this run useful?"]') ?? null) !==
      null,
    refused:
      part?.textContent.includes(
        "The workflow, its runs or an assessment changed."
      ) ?? false,
  };
};

/** Which of the run list's Assess, Older and Newer can be pressed. */
const pressable = (): boolean[] =>
  ["Assess", "Older", "Newer"].map(
    (words) => button(words)?.disabled === false
  );

/** The button tracking version 26.12.4. */
const trackButton = (): HTMLButtonElement | undefined =>
  button("Track version 26.12.4");

/** Whether version 26.12.4 can be tracked. */
const trackable = (): boolean => trackButton()?.disabled === false;

/**
 * What of the run list can be pressed while a change is answered; then
 * presses the other run's Assess, as an admin might meanwhile.
 */
const whileAnswered = async (): Promise<boolean[]> => {
  await settle();
  const shownThen = pressable();
  press("Assess");
  await settle();
  return shownThen;
};

/** Whether the page says one was just hidden for every admin. */
const saysHidden = (): boolean =>
  document.body.textContent.includes(
    "is hidden for every admin until its evidence changes"
  );

/** Whether the page stands busy, and whether it says it has nothing yet. */
const emptyState = () => ({
  busy: document.querySelector('[aria-busy="true"]') !== null,
  empty: document.body.textContent.includes("Nothing to automate yet"),
});

/** Selects a pill tab by its label prefix. */
const pickTab = (prefix: string): void => {
  const tab = [
    ...document.querySelectorAll<HTMLButtonElement>('[role="tab"]'),
  ].find((each) => wordsOf(each).startsWith(prefix));
  act(() => {
    tab?.click();
  });
};

/** Types `value` into the search input. */
const searchFor = (value: string): void => {
  const input = document.querySelector<HTMLInputElement>(
    'input[type="search"]'
  );
  if (input === null) {
    throw new Error("Missing search input");
  }
  act(() => {
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

const both = (id: number, toldOnly: string[] | null): Opportunity => ({
  ...proposed(id, `routine ${id}`, "workflow", id),
  basis: "both",
  seen: {
    repeated: false,
    steps: [
      {
        system: "zendesk",
        step: "tickets.read",
        hoursAfter: null,
        possibleCrossSystemEffect: false,
      },
    ],
    variants: [],
  },
  differs: { seenOnly: [], toldOnly },
});

const observed = proposed(
  2,
  "exact invoices.read → … → sheets rows.add",
  null,
  null,
  {
    steps: [],
    casesPerWeek: null,
    basis: "observed",
    seen: {
      repeated: true,
      steps: [
        {
          system: "exact",
          step: "invoices.read",
          hoursAfter: null,
          possibleCrossSystemEffect: false,
        },
        {
          system: "exact",
          step: "invoices.list",
          hoursAfter: 0,
          possibleCrossSystemEffect: false,
        },
        {
          system: "sheets",
          step: "rows.add",
          hoursAfter: 1,
          possibleCrossSystemEffect: true,
        },
      ],
      variants: [],
    },
  }
);

/** The figures of the stat group named `label`, in order. */
const figuresOf = (label: string): string[] =>
  [
    ...document.querySelectorAll(
      `[aria-label="${label}"] [data-slot="stat"] span`
    ),
  ].map(wordsOf);

/** Types `value` into `input`, as a person does. */
const typeInto = (input: HTMLInputElement | undefined, value: string) => {
  if (input === undefined) {
    throw new Error("Missing minutes field");
  }
  act(() => {
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    input.dispatchEvent(new Event("change", { bubbles: true }));
  });
};

const chooseWorkflow = async (index: number) => {
  openRowNamed("Closing the month");
  await settle();
  const select = sidePanel()?.querySelector<HTMLElement>('[role="combobox"]');
  act(() => {
    select?.click();
  });
  await settle();
  const options = [
    ...document.querySelectorAll<HTMLElement>('[role="option"]'),
  ];
  expect(options.map((option) => option.textContent)).toStrictEqual([
    "Month end · monthly · 26.12.3",
    "Month end · other-monthly · 26.12.3",
  ]);
  act(() => {
    options[index]?.click();
  });
  await settle();
};

describe("Opportunities", () => {
  beforeEach(() => {
    i18n.loadAndActivate({ locale: "en", messages: {} });
    // Wide enough for PageWithPanel to seat the side panel beside the page.
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue(
      DOMRect.fromRect({ width: 1188, height: 800 })
    );
  });

  afterEach(() => {
    vi.restoreAllMocks();
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    forgetActiveChats();
    localStorage.clear();
    sessionStorage.clear();
  });

  it("stands busy until core answers, then keeps the normal header and shows one calm empty line", async () => {
    const { promise, resolve } = Promise.withResolvers<Opportunity[]>();
    const { loaded, router } = await shown(promise);
    const waiting = { ...emptyState(), router: router.state.status };
    resolve([]);
    await act(async () => {
      await loaded;
    });

    expect({
      waiting,
      answered: {
        ...emptyState(),
        router: router.state.status,
        hasTabs: document.querySelector('[role="tablist"]') !== null,
        hasSearch: document.querySelector('input[type="search"]') !== null,
      },
    }).toStrictEqual({
      waiting: { busy: true, empty: false, router: "pending" },
      answered: {
        busy: false,
        empty: true,
        router: "idle",
        hasTabs: true,
        hasSearch: true,
      },
    });
  });

  it("drops a link hidden since Home loaded but still opens it from Hidden", async () => {
    const { router } = await shown(
      [
        proposed(1, "closing the month", "workflow", 9, {
          dismissed: true,
          dismissal: { id: "hidden", reason: null },
        }),
      ],
      undefined,
      "/brain/opportunities?opportunity=work-1"
    );
    await settle();
    expect({
      panel: sidePanel(),
      search: router.state.location.searchStr,
    }).toStrictEqual({ panel: null, search: "" });
    pickTab("Hidden");
    openRowNamed("Closing the month");
    await settle();
    expect(sidePanel()?.textContent).toContain("Show again");
  });

  it.each([false, true])(
    "shows a hidden card without a decision for review only (staff: %s)",
    async (staff) => {
      await shown(
        [proposed(1, "closing the month", "workflow", 9, { dismissed: true })],
        undefined,
        undefined,
        undefined,
        staff
      );
      pickTab("Hidden");
      const row = button("Show again");
      openRowNamed("Closing the month");
      await settle();
      expect(sidePanel()?.textContent).toContain("Closing the month");
      const panel = [...(sidePanel()?.querySelectorAll("button") ?? [])].find(
        (each) => wordsOf(each) === "Show again"
      );
      expect([row?.disabled, panel?.disabled]).toStrictEqual(
        staff ? [undefined, undefined] : [true, true]
      );
    }
  );

  it("shows each row's title, team and rounded savings, and opens full details in the side panel", async () => {
    const { router } = await shown([
      proposed(1, "closing the month", "workflow", 9.4, {
        teamName: "Finance",
        setup: ["Exact Online"],
        personApproves: [2],
        casesRange: { low: 140, high: 280, between: "people" },
      }),
      proposed(2, "updating broker details", "workflow", 0.3, {
        teamName: "Operations",
      }),
    ]);

    const firstRow = document.querySelector('[data-slot="item"]');
    const rowPress = firstRow?.querySelector<HTMLElement>("[data-row-press]");
    const rowText = firstRow?.textContent ?? "";
    expect({
      titles: rowTitles(),
      rowLabel: rowPress ? wordsOf(rowPress) : "",
      hasSaving: rowText.includes("~9 hrs/wk"),
      hasUnderHour: document.body.textContent.includes("<1 hr/wk"),
      panelBefore: sidePanel() !== null,
    }).toStrictEqual({
      titles: ["Closing the month", "Updating broker details"],
      rowLabel: "Closing the month Finance",
      hasSaving: true,
      hasUnderHour: true,
      panelBefore: false,
    });

    openRowNamed("Closing the month");
    await settle();

    const panelText = sidePanel()?.textContent ?? "";
    expect({
      searchStr: router.state.location.searchStr,
      panelOpen: sidePanel() !== null,
      hasRange: panelText.includes(
        "140–280, going by the quietest to the busiest person"
      ),
      hasSetup: panelText.includes("This needs Exact Online."),
      hasApproval: panelText.includes("A person approves"),
      hasConnectorsLink:
        sidePanel()?.querySelector('a[href="/connectors"]') !== null,
    }).toStrictEqual({
      searchStr: "?opportunity=work-1",
      panelOpen: true,
      hasRange: true,
      hasSetup: true,
      hasApproval: true,
      hasConnectorsLink: true,
    });
  });

  it("keeps a rejected link visible until reopening shows the workflow another person chose", async () => {
    await shown([
      proposed(1, "closing the month", "workflow", 9, {
        drawingSource: "source-1",
      }),
      proposed(2, "another routine", "app", 4),
    ]);
    await chooseWorkflow(1);
    press("Link workflow");
    await settle();
    expect(sidePanel()?.textContent).toContain(
      "The opportunity or workflow changed"
    );
    openRowNamed("Another routine");
    await settle();
    openRowNamed("Closing the month");
    await settle();
    expect(sidePanel()?.textContent).toContain(
      "Month end · monthly · Version 26.12.3"
    );
  });

  it("links only the selected publication and separates the frozen estimate from percentages of started runs", async () => {
    const { linked, recordRuns, calls } = await shown([
      proposed(1, "closing the month", "workflow", 9, {
        drawingSource: "source-1",
      }),
      proposed(2, "another routine", "app", 4),
    ]);
    await chooseWorkflow(0);
    expect(linked).toStrictEqual([]);
    press("Link workflow");
    await settle();
    expect(linked).toStrictEqual([
      {
        routine: "work-1",
        evidence: "drawing-1",
        drawingSource: "source-1",
        workflowId: "month",
        version: 3,
      },
    ]);
    const initial = sidePanel()?.textContent ?? "";
    expect({
      reads: calls.filter((call) => call === "list").length,
      estimate: initial.includes("Interview estimate when linked"),
      hours: initial.includes("7.5"),
      range: initial.includes("8–16, quiet to busy week"),
      rate: initial.includes("%"),
      version: initial.includes("26.12.3"),
    }).toStrictEqual({
      reads: 2,
      estimate: true,
      hours: true,
      range: true,
      rate: false,
      version: true,
    });
    recordRuns();
    openRowNamed("Another routine");
    await settle();
    openRowNamed("Closing the month");
    await settle();
    const figures = [
      ...document.querySelectorAll(
        '[aria-label="Workflow runs"] [data-slot="stat"] span'
      ),
    ];
    expect(figures.map(wordsOf)).toStrictEqual([
      "8",
      "6",
      "75.0%",
      "1",
      "12.5%",
      "2",
      "25.0%",
    ]);
  });

  it("shows what admins reported per tracked version, the minutes only over timed runs, saved, lost and none apart", async () => {
    const { measure } = await shown([
      proposed(1, "closing the month", "workflow", 9, {
        drawingSource: "source-1",
      }),
    ]);
    measure(
      linkedOutcome({
        linked: versionFigures(3, "26.12.3", {
          runs: 6,
          completed: 4,
          failed: 1,
          assessed: 3,
          useful: 2,
          timed: 2,
          savedMinutes: -15,
        }),
        improved: versionFigures(4, "26.12.4", {
          runs: 2,
          completed: 1,
          failed: 1,
          assessed: 2,
          useful: 2,
          timed: 1,
          savedMinutes: 0,
        }),
      })
    );
    openRowNamed("Closing the month");
    await settle();
    const text = sidePanel()?.textContent ?? "";
    expect({
      linked: figuresOf("Assessments"),
      improved: figuresOf("Assessments after improving"),
      improvedRuns: figuresOf("Runs after improving").slice(0, 1),
      audience: text.includes(
        "Only your company’s admins see and change these assessments"
      ),
      estimated: /hours? saved/iu.test(text),
    }).toStrictEqual({
      linked: [
        "2 of 3 assessed",
        "3 of 5 finished",
        "15 minutes lost",
        "across 2 timed runs",
      ],
      improved: [
        "2 of 2 assessed",
        "2 of 2 finished",
        "No difference",
        "across 1 timed run",
      ],
      improvedRuns: ["2"],
      audience: true,
      estimated: false,
    });
  });

  it("assesses a failed run with both minutes, corrects and withdraws it at the revision read, and hands off to the run, the builder and the improved version", async () => {
    const { measure, changes } = await shown([
      proposed(1, "closing the month", "workflow", 9, {
        drawingSource: "source-1",
      }),
    ]);
    measure(linkedOutcome({ trackable: { version: 4, label: "26.12.4" } }), [
      {
        id: "run-1",
        version: 3,
        status: "failed",
        startedAt: "2026-12-02T10:00:00Z",
        assessment: null,
      },
    ]);
    openRowNamed("Closing the month");
    await settle();
    const links = () =>
      [...(sidePanel()?.querySelectorAll("a") ?? [])].map((each) => [
        wordsOf(each),
        each.getAttribute("href"),
      ]);
    expect(links()).toStrictEqual([
      ["Open the workflow", "/workflows/month"],
      ["Open run", "/workflows/month/runs/run-1"],
    ]);
    press("Assess");
    await settle();
    const select = sidePanel()?.querySelector<HTMLElement>(
      '[aria-label="Was this run useful?"]'
    );
    act(() => {
      select?.click();
    });
    await settle();
    const useful = [
      ...document.querySelectorAll<HTMLElement>('[role="option"]'),
    ].find((option) => wordsOf(option) === "Useful");
    act(() => {
      useful?.click();
    });
    await settle();
    const [manual, actual] = [
      ...(sidePanel()?.querySelectorAll<HTMLInputElement>(
        '[data-slot="field"] input:not([type="hidden"])'
      ) ?? []),
    ];
    typeInto(manual, "30");
    await settle();
    const halfTimed = {
      says: sidePanel()?.textContent.includes(
        "Give both minutes, or leave both empty."
      ),
      disabled: button("Save assessment")?.disabled,
    };
    typeInto(actual, "0");
    await settle();
    press("Save assessment");
    await settle();
    const saved = sidePanel()?.textContent.includes(
      "Useful · 30 min by hand, 0 min with the workflow"
    );
    press("Correct");
    await settle();
    press("Withdraw assessment");
    await settle();
    press("Track version 26.12.4");
    await settle();
    expect({
      halfTimed,
      saved,
      changes,
      tracked: sidePanel()?.textContent.includes("Runs after improving"),
    }).toStrictEqual({
      halfTimed: { says: true, disabled: true },
      saved: true,
      changes: [
        {
          routine: "work-1",
          drawingSource: "source-1",
          runId: "run-1",
          revision: null,
          useful: true,
          minutes: { manual: 30, actual: 0 },
        },
        {
          routine: "work-1",
          drawingSource: "source-1",
          runId: "run-1",
          revision: "rev-1",
        },
        { routine: "work-1", drawingSource: "source-1", version: 4 },
      ],
      tracked: true,
    });
  });

  it("opens a draft afresh when another admin changed the run, never sending it with their revision, and reads one page per Older and Newer", async () => {
    const { measure, changes, calls } = await shown([
      proposed(1, "closing the month", "workflow", 9, {
        drawingSource: "source-1",
      }),
    ]);
    measure(
      linkedOutcome(),
      threeRuns({ revision: "theirs-1", useful: true, minutes: null })
    );
    openRowNamed("Closing the month");
    await settle();
    press("Correct");
    await settle();
    const minutes = () => [
      ...(sidePanel()?.querySelectorAll<HTMLInputElement>(
        '[data-slot="field"] input:not([type="hidden"])'
      ) ?? []),
    ];
    const [manual, actual] = minutes();
    typeInto(manual, "10");
    typeInto(actual, "5");
    await settle();
    // Another admin corrects the same run meanwhile.
    measure(
      linkedOutcome(),
      threeRuns({
        revision: "theirs-2",
        useful: false,
        minutes: { manual: 20, actual: 25 },
      })
    );
    press("Save assessment");
    await settle();
    const refused = {
      says: sidePanel()?.textContent.includes(
        "The workflow, its runs or an assessment changed."
      ),
      reopened: minutes().map(({ value }) => value),
    };
    press("Save assessment");
    await settle();
    press("Older");
    await settle();
    const shownRuns = () =>
      [
        ...(sidePanel()?.querySelectorAll<HTMLAnchorElement>(
          'a[href*="/runs/"]'
        ) ?? []),
      ].map((each) => each.getAttribute("href"));
    const older = shownRuns();
    press("Newer");
    await settle();
    const newer = shownRuns();
    expect({
      refused,
      sent: changes.map((each) =>
        "minutes" in each ? [each.revision, each.minutes] : each
      ),
      older,
      newer,
      reads: calls.filter((each) => each.startsWith("runs after")),
    }).toStrictEqual({
      refused: { says: true, reopened: ["20", "25"] },
      sent: [
        ["theirs-1", { manual: 10, actual: 5 }],
        ["theirs-2", { manual: 20, actual: 25 }],
      ],
      older: ["/workflows/month/runs/run-3"],
      newer: ["/workflows/month/runs/run-1", "/workflows/month/runs/run-2"],
      reads: [
        "runs after none",
        "runs after none",
        "runs after none",
        "runs after run-2",
        "runs after none",
      ],
    });
  });

  it("keeps other runs' forms and the pages shut while a change is answered, so its outcome lands on the form it came from", async () => {
    const { measure, holdAnswers } = await shown([
      proposed(1, "closing the month", "workflow", 9, {
        drawingSource: "source-1",
      }),
    ]);
    measure(
      linkedOutcome(),
      threeRuns({ revision: "theirs-1", useful: true, minutes: null })
    );
    openRowNamed("Closing the month");
    await settle();
    press("Correct");
    await settle();
    let release = holdAnswers();
    press("Save assessment");
    const savingShown = await whileAnswered();
    release();
    await settle();
    const saved = { run1: runShown("run-1"), run2: runShown("run-2") };

    press("Correct");
    await settle();
    // Another admin corrects the same run meanwhile.
    measure(
      linkedOutcome(),
      threeRuns({ revision: "theirs-2", useful: false, minutes: null })
    );
    release = holdAnswers();
    press("Save assessment");
    const refusedShown = await whileAnswered();
    release();
    await settle();
    expect({
      savingShown,
      saved,
      refusedShown,
      refused: { run1: runShown("run-1"), run2: runShown("run-2") },
      pressable: pressable(),
    }).toStrictEqual({
      savingShown: [false, false, false],
      saved: {
        run1: { form: false, refused: false },
        run2: { form: false, refused: false },
      },
      refusedShown: [false, false, false],
      refused: {
        run1: { form: true, refused: true },
        run2: { form: false, refused: false },
      },
      pressable: [true, true, false],
    });
  });

  it("closes the form and keeps every change shut while another page is read, so coming back never shows a stale draft", async () => {
    const { measure, holdPages, changes } = await shown([
      proposed(1, "closing the month", "workflow", 9, {
        drawingSource: "source-1",
      }),
    ]);
    measure(
      linkedOutcome(),
      threeRuns({ revision: "theirs-1", useful: true, minutes: null })
    );
    openRowNamed("Closing the month");
    await settle();
    press("Correct");
    await settle();
    const release = holdPages();
    press("Older");
    await settle();
    const whileRead = {
      run1: runShown("run-1"),
      pressable: ["Correct", "Assess", "Save assessment"].map(
        (words) => button(words)?.disabled === false
      ),
    };
    press("Save assessment");
    press("Correct");
    await settle();
    release();
    await settle();
    press("Newer");
    await settle();
    expect({
      whileRead,
      back: runShown("run-1"),
      sent: changes.length,
    }).toStrictEqual({
      whileRead: {
        run1: { form: false, refused: false },
        pressable: [false, false, false],
      },
      back: { form: false, refused: false },
      sent: 0,
    });
  });

  it("keeps every change shut until the page read after a save or a refusal lands, so nothing goes out on a stale revision and no draft is lost", async () => {
    const { measure, holdPages, changes } = await shown([
      proposed(1, "closing the month", "workflow", 9, {
        drawingSource: "source-1",
      }),
    ]);
    measure(
      linkedOutcome(),
      threeRuns({ revision: "theirs-1", useful: true, minutes: null })
    );
    openRowNamed("Closing the month");
    await settle();
    press("Correct");
    await settle();
    let release = holdPages();
    press("Save assessment");
    await settle();
    const savedWhileRead = pressable();
    press("Assess");
    await settle();
    const assessedWhileRead = runShown("run-2");
    release();
    await settle();
    const savedRead = pressable();

    press("Correct");
    await settle();
    // Another admin corrects the same run meanwhile.
    measure(
      linkedOutcome(),
      threeRuns({
        revision: "theirs-2",
        useful: false,
        minutes: { manual: 20, actual: 25 },
      })
    );
    release = holdPages();
    press("Save assessment");
    await settle();
    const refusedWhileRead = {
      run1: runShown("run-1"),
      save: button("Save assessment")?.disabled,
      pressable: pressable(),
    };
    press("Save assessment");
    await settle();
    release();
    await settle();
    const minutes = () =>
      [
        ...(sidePanel()?.querySelectorAll<HTMLInputElement>(
          '[data-slot="field"] input:not([type="hidden"])'
        ) ?? []),
      ].map(({ value }) => value);
    const reopened = minutes();
    const [, actual] =
      sidePanel()?.querySelectorAll<HTMLInputElement>(
        '[data-slot="field"] input:not([type="hidden"])'
      ) ?? [];
    typeInto(actual, "15");
    await settle();
    press("Save assessment");
    await settle();
    expect({
      savedWhileRead,
      assessedWhileRead,
      savedRead,
      refusedWhileRead,
      reopened,
      sent: changes.map((each) =>
        "minutes" in each ? [each.revision, each.minutes] : each
      ),
    }).toStrictEqual({
      savedWhileRead: [false, false, false],
      assessedWhileRead: { form: false, refused: false },
      savedRead: [true, true, false],
      refusedWhileRead: {
        run1: { form: true, refused: true },
        save: true,
        pressable: [false, false, false],
      },
      reopened: ["20", "25"],
      sent: [
        ["theirs-1", null],
        ["rev-1", null],
        ["theirs-2", { manual: 20, actual: 15 }],
      ],
    });
  });

  it("keeps every change shut until the outcome read after a change lands too, so a failed read takes no draft begun meanwhile", async () => {
    const { measure, holdOutcomes, failOutcomes, changes } = await shown([
      proposed(1, "closing the month", "workflow", 9, {
        drawingSource: "source-1",
      }),
    ]);
    measure(
      linkedOutcome({ trackable: { version: 4, label: "26.12.4" } }),
      threeRuns({ revision: "theirs-1", useful: true, minutes: null })
    );
    openRowNamed("Closing the month");
    await settle();
    press("Correct");
    await settle();
    const release = holdOutcomes();
    press("Save assessment");
    await settle();
    // The page of runs read after the save has landed; the outcome hasn't.
    const whileRead = {
      pressable: ["Correct", "Assess", "Older", "Track version 26.12.4"].map(
        (words) => button(words)?.disabled === false
      ),
      figures: figuresOf("Assessments").length > 0,
    };
    press("Correct");
    press("Track version 26.12.4");
    await settle();
    failOutcomes(true);
    release();
    await settle();
    const failed = {
      form: runShown("run-1").form,
      retry: button("Try again") !== undefined,
      figures: figuresOf("Assessments").length > 0,
    };
    failOutcomes(false);
    press("Try again");
    await settle();
    expect({
      whileRead,
      failed,
      back: pressable(),
      sent: changes.length,
    }).toStrictEqual({
      whileRead: { pressable: [false, false, false, false], figures: true },
      failed: { form: false, retry: true, figures: false },
      back: [true, true, false],
      sent: 1,
    });
  });

  it("says a refusal above the page once the read after it moved its run off the page, and forgets it on turning the page", async () => {
    const { measure } = await shown([
      proposed(1, "closing the month", "workflow", 9, {
        drawingSource: "source-1",
      }),
    ]);
    const tracking = linkedOutcome({
      trackable: { version: 4, label: "26.12.4" },
    });
    measure(tracking, [
      finishedRun("run-1"),
      finishedRun("run-2", {
        revision: "theirs-1",
        useful: true,
        minutes: null,
      }),
      finishedRun("run-3"),
    ]);
    openRowNamed("Closing the month");
    await settle();
    press("Correct");
    await settle();
    // Another admin corrects run 2 and a newer run finishes meanwhile.
    measure(tracking, [
      finishedRun("run-0"),
      finishedRun("run-1"),
      finishedRun("run-2", {
        revision: "theirs-2",
        useful: true,
        minutes: null,
      }),
      finishedRun("run-3"),
    ]);
    press("Save assessment");
    await settle();
    const refusedSays = () =>
      (sidePanel()?.textContent.match(/Run started .+?: The workflow/gu) ?? [])
        .length;
    const refused = {
      says: refusedSays(),
      canTrack: trackable(),
      run2: runShown("run-2"),
      shownRuns: [
        ...(sidePanel()?.querySelectorAll('a[href*="/runs/"]') ?? []),
      ].map((each) => each.getAttribute("href")),
    };
    press("Older");
    await settle();
    expect({
      refused,
      older: { says: refusedSays(), run2: runShown("run-2") },
    }).toStrictEqual({
      refused: {
        says: 1,
        canTrack: true,
        run2: { form: false, refused: false },
        shownRuns: [
          "/workflows/month/runs/run-0",
          "/workflows/month/runs/run-1",
        ],
      },
      older: { says: 0, run2: { form: false, refused: false } },
    });
  });

  it("says which run a change whose answer dropped was for, and that it may have gone through, once the read after it moved the run off the page", async () => {
    const { measure, dropAnswer, changes } = await shown([
      proposed(1, "closing the month", "workflow", 9, {
        drawingSource: "source-1",
      }),
    ]);
    measure(linkedOutcome(), [
      finishedRun("run-1"),
      finishedRun("run-2", {
        revision: "theirs-1",
        useful: true,
        minutes: null,
      }),
      finishedRun("run-3"),
    ]);
    openRowNamed("Closing the month");
    await settle();
    press("Correct");
    await settle();
    // A newer run finishes meanwhile; core makes the change, but its answer
    // never arrives.
    measure(linkedOutcome(), [
      finishedRun("run-0"),
      finishedRun("run-1"),
      finishedRun("run-2", {
        revision: "theirs-1",
        useful: true,
        minutes: null,
      }),
      finishedRun("run-3"),
    ]);
    dropAnswer();
    press("Save assessment");
    await settle();
    const text = sidePanel()?.textContent ?? "";
    expect({
      says: text.includes(
        `Run started ${formatDateTime("2026-12-02T10:00:00Z")}: ${droppedChangeText()}`
      ),
      saysFailed: text.includes("didn’t go through"),
      run2: runShown("run-2"),
      sent: changes.length,
    }).toStrictEqual({
      says: true,
      saysFailed: false,
      run2: { form: false, refused: false },
      sent: 1,
    });
  });

  it("keeps Track shut while an assessment is answered and until both reads after it land, in either order", async () => {
    const { measure, holdAnswers, holdPages, holdOutcomes, changes } =
      await shown([
        proposed(1, "closing the month", "workflow", 9, {
          drawingSource: "source-1",
        }),
      ]);
    measure(
      linkedOutcome({ trackable: { version: 4, label: "26.12.4" } }),
      threeRuns({ revision: "theirs-1", useful: true, minutes: null })
    );
    openRowNamed("Closing the month");
    await settle();
    press("Correct");
    await settle();
    const releaseAnswer = holdAnswers();
    press("Save assessment");
    await settle();
    const answered = trackable();
    let releasePages = holdPages();
    let releaseOutcomes = holdOutcomes();
    releaseAnswer();
    await settle();
    const bothRead = trackable();
    releaseOutcomes();
    await settle();
    const pageRead = trackable();
    press("Track version 26.12.4");
    await settle();
    releasePages();
    await settle();
    const firstLanded = trackable();

    press("Correct");
    await settle();
    releasePages = holdPages();
    releaseOutcomes = holdOutcomes();
    press("Save assessment");
    await settle();
    releasePages();
    await settle();
    const outcomeRead = trackable();
    press("Track version 26.12.4");
    await settle();
    releaseOutcomes();
    await settle();
    expect({
      answered,
      bothRead,
      pageRead,
      firstLanded,
      outcomeRead,
      bothLanded: trackable(),
      sent: changes.map((each) => ("version" in each ? "track" : "assess")),
    }).toStrictEqual({
      answered: false,
      bothRead: false,
      pageRead: false,
      firstLanded: true,
      outcomeRead: false,
      bothLanded: true,
      sent: ["assess", "assess"],
    });
  });

  it("shows the tracked version after core saves it but its answer is lost", async () => {
    const { measure, dropAnswer, changes } = await shown([
      proposed(1, "closing the month", "workflow", 9, {
        drawingSource: "source-1",
      }),
    ]);
    measure(linkedOutcome({ trackable: { version: 4, label: "26.12.4" } }), []);
    openRowNamed("Closing the month");
    await settle();
    dropAnswer();
    press("Track version 26.12.4");
    await settle();
    expect({
      tracked: sidePanel()?.textContent.includes("Runs after improving"),
      canTrack: trackable(),
      sent: changes.length,
    }).toStrictEqual({ tracked: true, canTrack: false, sent: 1 });
  });

  it("tracks a version only with no run's form open, keeping its draft, and keeps every run shut while tracking is answered", async () => {
    const { measure, holdAnswers, changes } = await shown([
      proposed(1, "closing the month", "workflow", 9, {
        drawingSource: "source-1",
      }),
    ]);
    const tracking = linkedOutcome({
      trackable: { version: 4, label: "26.12.4" },
    });
    measure(
      tracking,
      threeRuns({ revision: "theirs-1", useful: true, minutes: null })
    );
    openRowNamed("Closing the month");
    await settle();
    // The last run on the page, which a newer run would push off it.
    press("Assess");
    await settle();
    const [manual] =
      sidePanel()?.querySelectorAll<HTMLInputElement>(
        '[data-slot="field"] input:not([type="hidden"])'
      ) ?? [];
    typeInto(manual, "30");
    await settle();
    measure(tracking, [
      finishedRun("run-0"),
      ...threeRuns({ revision: "theirs-1", useful: true, minutes: null }),
    ]);
    const says = () =>
      sidePanel()?.textContent.includes(
        "Save or cancel the run assessment you’re editing to track version 26.12.4."
      ) ?? false;
    press("Track version 26.12.4");
    await settle();
    const editing = {
      track: trackButton()?.disabled,
      says: says(),
      draft: manual?.value,
      sent: changes.length,
    };
    press("Cancel");
    await settle();
    const cancelled = {
      form: runShown("run-2").form,
      track: trackButton()?.disabled,
      says: says(),
    };
    const release = holdAnswers();
    press("Track version 26.12.4");
    await settle();
    const whileTracked = ["Correct", "Assess", "Older"].map(
      (words) => button(words)?.disabled === false
    );
    press("Assess");
    await settle();
    const opened = runShown("run-0").form || runShown("run-2").form;
    release();
    await settle();
    expect({
      editing,
      cancelled,
      whileTracked,
      opened,
      tracked: {
        shown: sidePanel()?.textContent.includes("Runs after improving"),
        track: trackButton(),
        runs: [
          ...(sidePanel()?.querySelectorAll('a[href*="/runs/"]') ?? []),
        ].map((each) => each.getAttribute("href")),
      },
      back: pressable(),
      sent: changes,
    }).toStrictEqual({
      editing: { track: true, says: true, draft: "30", sent: 0 },
      cancelled: { form: false, track: false, says: false },
      whileTracked: [false, false, false],
      opened: false,
      tracked: {
        shown: true,
        track: undefined,
        runs: ["/workflows/month/runs/run-0", "/workflows/month/runs/run-1"],
      },
      back: [true, true, false],
      sent: [{ routine: "work-1", drawingSource: "source-1", version: 4 }],
    });
  });

  it("filters by pill tabs and search, and clears search back to the list", async () => {
    await shown([
      proposed(1, "closing the month", "workflow", 9, { teamName: "Finance" }),
      proposed(2, "tracking tenders", "app", 8, { teamName: "Sales" }),
      proposed(3, "answering how-to questions", "skill", 7, {
        teamName: "Support",
      }),
      proposed(4, "old routine", "workflow", 2, {
        teamName: "Finance",
        dismissed: true,
      }),
    ]);

    const initial = rowTitles();

    pickTab("Apps");
    const apps = rowTitles();

    pickTab("Hidden");
    const hidden = rowTitles();

    pickTab("All");
    searchFor("finance");
    const searched = rowTitles();

    searchFor("nothing-here");
    const noMatch = document.body.textContent.includes(
      "No opportunities match “nothing-here”"
    );
    press("Clear search");
    const cleared = rowTitles();

    expect({
      initial,
      apps,
      hidden,
      searched,
      noMatch,
      cleared,
    }).toStrictEqual({
      initial: [
        "Closing the month",
        "Tracking tenders",
        "Answering how-to questions",
      ],
      apps: ["Tracking tenders"],
      hidden: ["Old routine"],
      searched: ["Closing the month"],
      noMatch: true,
      cleared: [
        "Closing the month",
        "Tracking tenders",
        "Answering how-to questions",
      ],
    });
  });

  it("hides one for every admin from its panel, then shows it as core lists it read again: open again once its evidence changed", async () => {
    let core = [proposed(1, "closing the month", "workflow", 9)];
    const { calls, readAgain, brainReads } = await shown(
      () => core,
      (routine, hide) => {
        core = core.map((each) =>
          each.routine === routine ? { ...each, dismissed: !hide } : each
        );
      }
    );
    openRowNamed("Closing the month");
    await settle();
    const read = readAgain();
    press("Hide for every admin");
    await act(async () => {
      await read;
    });

    expect({
      calls,
      open: rowTitles(),
      saysHidden: saysHidden(),
      brainReads: brainReads(),
    }).toStrictEqual({
      calls: ["list", "dismiss work-1", "list"],
      open: ["Closing the month"],
      saysHidden: false,
      brainReads: 1,
    });
  });

  it("waits for the read after a change before it takes another, then shows one hidden again with Undo", async () => {
    const current = proposed(1, "closing the month", "workflow", 9);
    let core = [current];
    const held = Promise.withResolvers<boolean>();
    const askedAgain = Promise.withResolvers<boolean>();
    let holding = false;
    const { calls, readAgain, brainReads, restored } = await shown(
      async () => {
        if (holding) {
          askedAgain.resolve(true);
          await held.promise;
        }
        return core;
      },
      (_routine, hide) => {
        core = [
          hide
            ? {
                ...current,
                dismissed: true,
                dismissal: { id: "decision", reason: null },
              }
            : current,
        ];
      }
    );
    openRowNamed("Closing the month");
    await settle();
    holding = true;
    const hiding = readAgain();
    press("Hide for every admin");
    await act(async () => {
      await askedAgain.promise;
    });
    const whileReading = {
      saysHidden: saysHidden(),
      undo: button("Undo")?.disabled,
    };
    held.resolve(true);
    await act(async () => {
      await hiding;
    });
    const hidden = {
      saysHidden: saysHidden(),
      undo: button("Undo")?.disabled,
      open: rowTitles(),
    };
    const showing = readAgain();
    press("Undo");
    await act(async () => {
      await showing;
    });

    expect({
      whileReading,
      restored,
      hidden,
      shown: { saysHidden: saysHidden(), open: rowTitles() },
      calls,
      brainReads: brainReads(),
    }).toStrictEqual({
      whileReading: { saysHidden: true, undo: true },
      restored: [
        {
          id: "decision",
          reason: null,
          routine: current.routine,
          evidence: current.evidence,
        },
      ],
      hidden: { saysHidden: true, undo: false, open: [] },
      shown: { saysHidden: false, open: ["Closing the month"] },
      calls: ["list", "dismiss work-1", "list", "restore work-1", "list"],
      brainReads: 1,
    });
  });

  it("forgets Undo as soon as another admin replaces a hide, even on the same evidence", async () => {
    const current = proposed(1, "closing the month", "workflow", 9);
    let core = [current];
    const keep = (dismissed: boolean, id = "decision"): void => {
      core = [
        dismissed
          ? { ...current, dismissed, dismissal: { id, reason: null } }
          : current,
      ];
    };
    const { router, readAgain } = await shown(
      () => core,
      (_routine, hide) => {
        keep(hide);
      }
    );
    openRowNamed("Closing the month");
    await settle();
    const hiding = readAgain();
    press("Hide for every admin");
    await act(async () => {
      await hiding;
    });
    const hidden = saysHidden();
    for (const dismissed of [true, false, true]) {
      keep(dismissed, "replacement");
      // oxlint-disable-next-line no-await-in-loop -- one read after another
      await act(async () => {
        await router.invalidate({ sync: true });
      });
      expect(saysHidden()).toBeFalsy();
    }

    expect({ hidden, later: saysHidden() }).toStrictEqual({
      hidden: true,
      later: false,
    });
  });

  it("reads the Brain and its opportunities once, when a link read them ahead and is then followed", async () => {
    const { calls, router, brainReads } = await shown(
      [proposed(1, "closing the month", "workflow", 9)],
      undefined,
      "/"
    );
    await act(async () => {
      await router.preloadRoute({ to: "/brain/opportunities" });
    });
    const ahead = { calls: [...calls], brainReads: brainReads() };
    await act(async () => {
      await router.navigate({ to: "/brain/opportunities" });
    });
    await untilShown("[data-row-press]");

    expect({
      ahead,
      followed: { calls, brainReads: brainReads() },
    }).toStrictEqual({
      ahead: { calls: ["list"], brainReads: 1 },
      followed: { calls: ["list"], brainReads: 1 },
    });
  });

  it("says when core couldn't be read, and lists them once Try again reads them", async () => {
    let refuses = true;
    const { readAgain } = await shown(() => {
      if (refuses) {
        throw new Error("Core is down");
      }
      return [proposed(1, "closing the month", "workflow", 9)];
    });
    const failed = button("Try again") !== undefined;
    refuses = false;
    const read = readAgain();
    press("Try again");
    await act(async () => {
      await read;
    });
    await untilShown("[data-row-press]");

    expect({ failed, open: rowTitles() }).toStrictEqual({
      failed: true,
      open: ["Closing the month"],
    });
  });

  it("starts a chat directly for both workflow and App opportunities, links skills to Skills and covered changes to their App", async () => {
    const { sent, router } = await shown([
      proposed(1, "closing the month", "workflow", 9, { personApproves: [2] }),
      proposed(2, "tracking tenders", "app", 8),
      proposed(3, "answering how-to questions", "skill", 7),
      proposed(4, "coding invoices", "change", 6, {
        covers: { app: "app-p2p", name: "Purchase-to-Pay" },
      }),
    ]);

    expect({
      skillHref: controlNamed(
        "Draft: “Answering how-to questions”"
      )?.getAttribute("href"),
      changeHref: controlNamed("Open: “Purchase-to-Pay”")?.getAttribute("href"),
    }).toStrictEqual({
      skillHref: "/brain/skills?opportunity=work-3",
      changeHref: "/apps/app-p2p",
    });

    act(() => {
      controlNamed("Start: “Tracking tenders”")?.click();
    });
    await settle();

    expect(sent).toHaveLength(1);
    expect(sent[0]?.question.start?.make).toStrictEqual({ kind: "app" });
    expect(sent[0]?.question.text).toContain(
      "Draft an App for the opportunity “Tracking tenders”."
    );
    expect(router.state.location.pathname).toBe(`/chats/${sent[0]?.id}`);
  });

  it("opens a workflow chat with the steps and approvals from the selected opportunity", async () => {
    const { sent, router } = await shown([
      proposed(1, "closing the month", "workflow", 9, { personApproves: [2] }),
    ]);
    act(() => {
      controlNamed("Start: “Closing the month”")?.click();
    });
    await settle();
    expect(sent).toHaveLength(1);
    expect(sent[0]?.question.start?.make).toStrictEqual({ kind: "workflow" });
    expect(sent[0]?.question.text).toContain(
      "2. Do it (a person approves this step)"
    );
    expect(router.state.location.pathname).toBe(`/chats/${sent[0]?.id}`);
  });

  it.each([
    {
      suggestion:
        "Shared connections offer these actions. Check whether an existing App or workflow covers them",
      proposal: {},
    },
    {
      suggestion:
        "An existing App or workflow has permission to use all these actions. Check whether it already handles this work.",
      proposal: { relatedAutomation: true as const },
    },
  ])(
    "offers the same advice in the panel and chat without starting a build: $suggestion",
    async ({ suggestion, proposal }) => {
      const { sent } = await shown([
        { ...observed, form: "workflow", ...proposal },
      ]);
      const title = "Exact invoices.read → … → sheets rows.add";
      expect(document.body.textContent).toContain("3 observed steps");
      openRowNamed(title);
      await settle();
      expect(sidePanel()?.textContent).toContain(
        "At least five teammates completed this sequence more than once."
      );
      expect(sidePanel()?.textContent).toContain(suggestion);
      press("Explore in chat");
      await settle();
      expect(sent[0]?.question.start?.make).toBeUndefined();
      expect(sent[0]?.question.text).toContain(suggestion);
    }
  );

  const solveLabel = "Hide as already solved for everyone";
  const singleUndo = "Undo “already solved” for everyone";
  const latestUndo = "Undo the latest “already solved” decision for everyone";

  it("undoes earlier solved decisions from the current panel without hiding its new evidence", async () => {
    const current = proposed(1, "closing the month", "workflow", 9);
    const first = {
      id: "first",
      evidence: "oldest",
      solvedAt: Date.UTC(2026, 8, 10),
      count: 1,
    };
    const last = {
      id: "second",
      evidence: "latest",
      solvedAt: Date.UTC(2026, 9, 20),
      count: 2,
    };
    const remaining = [first, last];
    const reads = gate();
    const changes: boolean[] = [];
    const { readAgain, restored, dismissed } = await shown(
      async () => {
        await reads.passed();
        const previous = remaining.at(-1);
        return [
          previous ? { ...current, previouslySolved: previous } : current,
        ];
      },
      (_routine, hide) => {
        changes.push(hide);
        remaining.pop();
      }
    );
    openRowNamed("Closing the month");
    await settle();
    const undo = async (label: string, explanation: string) => {
      const action = button(label);
      if (!action) {
        throw new Error("Missing Undo action");
      }
      expect({
        description: descriptionOf(action),
        solve: button(solveLabel)?.disabled,
        undo: action.disabled,
      }).toStrictEqual({ description: explanation, solve: false, undo: false });
      const release = reads.hold();
      const read = readAgain();
      action.focus();
      press(label);
      await settle();
      expect([
        button(solveLabel)?.disabled,
        button(label)?.disabled,
      ]).toStrictEqual([true, true]);
      release();
      await act(async () => {
        await read;
      });
    };
    await undo(
      latestUndo,
      `This work was marked as solved 2 times, most recently on ${formatDate(last.solvedAt)}. It stays off Home until all those decisions are undone.`
    );
    expect(document.activeElement).toBe(button(singleUndo));
    await undo(
      singleUndo,
      `This work was marked as solved on ${formatDate(first.solvedAt)}. It stays off Home until that decision is undone.`
    );
    expect(document.activeElement).toBe(button(solveLabel));
    expect({
      restored,
      dismissed,
      changes,
      undo: button(singleUndo),
      rows: rowTitles(),
    }).toStrictEqual({
      restored: [last, first].map(({ id, evidence }) => ({
        routine: current.routine,
        evidence,
        id,
        reason: "solved",
      })),
      dismissed: [],
      changes: [false, false],
      undo: undefined,
      rows: ["Closing the month"],
    });
  });

  it.each([false, true])(
    "marks the current evidence as solved without undoing an earlier decision (previously solved: %s)",
    async (prior) => {
      const previous = {
        id: "earlier",
        evidence: "old",
        solvedAt: Date.UTC(2026, 8, 10),
        count: 1,
      };
      let card: Opportunity = prior
        ? { ...observed, previouslySolved: previous }
        : observed;
      const { dismissed, readAgain, restored } = await shown(
        () => [card],
        (_routine, hide) => {
          card = {
            ...observed,
            dismissed: hide,
            dismissal: { id: "decision", reason: "solved" },
          };
        }
      );
      const title = "Exact invoices.read → … → sheets rows.add";
      openRowNamed(title);
      await settle();
      const priorActions = () => [
        sidePanel()?.textContent.includes("This work was marked as solved"),
        button(singleUndo) !== undefined,
      ];
      expect(priorActions()).toStrictEqual([prior, prior]);
      const read = readAgain();
      expect(button(solveLabel)).toMatchObject({ disabled: false });
      press(solveLabel);
      await act(async () => {
        await read;
      });
      expect(sidePanel()).toBeNull();
      pickTab("Hidden");
      openRowNamed(title);
      await settle();
      expect(priorActions()).toStrictEqual([false, false]);
      expect({
        dismissed,
        restored,
        show: button("Show again")?.disabled,
      }).toStrictEqual({
        dismissed: [
          {
            routine: observed.routine,
            evidence: observed.evidence,
            reason: "solved",
          },
        ],
        restored: [],
        show: false,
      });
    }
  );

  it.each(["changed", "dropped"])(
    "refreshes the open panel after a %s decision and explains the failure there",
    async (failure) => {
      const current = proposed(1, "closing the month", "workflow", 9);
      let card: Opportunity = {
        ...current,
        previouslySolved: {
          id: "old",
          evidence: "older",
          solvedAt: Date.UTC(2026, 8, 10),
          count: 1,
        },
      };
      const { readAgain, calls, router } = await shown(
        () => [card, proposed(2, "another routine", "app", 4)],
        () => {
          card = current;
          if (failure === "changed") {
            throw brainErrors.create("brain.opportunity_changed");
          }
          throw new CoreDroppedError(new Error("Disconnected"));
        }
      );
      openRowNamed("Closing the month");
      await settle();
      const read = readAgain();
      press(singleUndo);
      await act(async () => {
        await read;
      });
      const message =
        failure === "changed"
          ? "The opportunity or workflow changed."
          : droppedChangeText();
      expect(sidePanel()?.textContent).toContain(message);
      expect({
        copies: document.body.textContent.split(message).length - 1,
        undo: button(singleUndo),
        calls,
      }).toStrictEqual({
        copies: 1,
        undo: undefined,
        calls: ["list", "restore work-1", "list"],
      });
      if (failure === "changed") {
        openRowNamed("Another routine");
        await settle();
      } else {
        await act(async () => {
          await router.navigate({ to: "/brain/opportunities" });
        });
      }
      expect(sidePanel()?.textContent.includes("Another routine")).toBe(
        failure === "changed" ? true : undefined
      );
      await vi.waitFor(() => {
        expect(document.body.textContent).not.toContain(message);
      });
      openRowNamed("Closing the month");
      await settle();
      expect(sidePanel()?.textContent).not.toContain(message);
    }
  );

  it("explores team activity from the panel in an ordinary chat with only the observed evidence", async () => {
    const { sent, router } = await shown([observed]);
    const title = "Exact invoices.read → … → sheets rows.add";
    expect(controlNamed(`Explore in chat: “${title}”`)?.textContent).toBe(
      "Explore in chat"
    );
    openRowNamed(title);
    await settle();
    const evidence =
      "At least five teammates completed this sequence of actions.";
    const panel = sidePanel();
    expect(panel?.textContent).toContain(evidence);
    expect(panel?.textContent).toContain(
      "Action in another system may have side effects"
    );
    const explore = [...(panel?.querySelectorAll("button") ?? [])].find(
      (each) => wordsOf(each) === "Explore in chat"
    );
    act(() => {
      explore?.click();
    });
    await settle();
    expect(
      sent.map(({ question }) => ({
        make: question.start?.make,
        text: question.text,
      }))
    ).toStrictEqual([
      {
        make: undefined,
        text: [
          `Help me explore “${title}”. Ask me whether these actions are related before suggesting improvements. Don’t build or change anything.`,
          evidence,
          "1. exact: invoices.read",
          "2. exact: invoices.list",
          "3. sheets: rows.add (action in another system may have side effects)",
        ].join("\n"),
      },
    ]);
    expect(router.state.location.pathname).toBe(`/chats/${sent[0]?.id}`);
  });

  it("keeps unstartable opportunities focusable and says why on hover and focus", async () => {
    const { sent } = await shown([
      proposed(1, "filing receipts", "connection", 6, { setup: ["HubSpot"] }),
      proposed(2, "reviewing invoices", null, 2),
    ]);

    const connectionBtn = controlNamed("Start: “Filing receipts”");
    const pendingBtn = controlNamed("Start: “Reviewing invoices”");
    if (connectionBtn === undefined || pendingBtn === undefined) {
      throw new Error("Missing disabled Start buttons");
    }

    // Focus shows the tooltip explaining why the connection-only row cannot be started.
    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true })
      );
      connectionBtn.focus();
      await Promise.resolve();
    });
    const connectionReason = "Connect HubSpot first.";
    expect({
      ariaDisabled: connectionBtn.getAttribute("aria-disabled"),
      tooltip: openTooltip()?.textContent,
      description: descriptionOf(connectionBtn),
    }).toStrictEqual({
      ariaDisabled: "true",
      tooltip: connectionReason,
      description: connectionReason,
    });

    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    await act(async () => {
      connectionBtn.blur();
      vi.advanceTimersByTime(durations.tooltipLeave + 50);
      await Promise.resolve();
    });

    // Hover shows the tooltip explaining why a description awaiting a proposal cannot be started.
    await act(async () => {
      pendingBtn.dispatchEvent(
        new PointerEvent("pointerenter", { pointerType: "mouse" })
      );
      vi.advanceTimersByTime(durations.tooltipDelay + 50);
      await Promise.resolve();
    });
    const pendingReason = "Grasp hasn't proposed how to build this yet.";
    expect({
      tooltip: openTooltip()?.textContent,
      description: descriptionOf(pendingBtn),
      sent: sent.length,
    }).toStrictEqual({
      tooltip: pendingReason,
      description: pendingReason,
      sent: 0,
    });
    vi.useRealTimers();
  });

  it("says described and seen use the same systems only once a proposal says which the description names", async () => {
    await shown([both(2, []), both(1, null)]);
    const same = "What was described and what was seen use the same systems.";

    openRowNamed("Routine 2");
    await settle();
    const withProposal = sidePanel()?.textContent.includes(same) ?? false;

    openRowNamed("Routine 1");
    await settle();
    const withoutProposal = sidePanel()?.textContent.includes(same) ?? false;

    expect({ withProposal, withoutProposal }).toStrictEqual({
      withProposal: true,
      withoutProposal: false,
    });
  });

  it("says what a range of cases a week runs between in the detail panel", async () => {
    await shown([
      proposed(1, "answering tickets", "workflow", 9, {
        casesRange: { low: 140, high: 280, between: "people" },
      }),
      proposed(2, "planning the rota", "workflow", 8, {
        casesRange: { low: 20, high: 40, between: "weeks" },
      }),
    ]);

    openRowNamed("Answering tickets");
    await settle();
    const people =
      sidePanel()?.textContent.includes(
        "140–280, going by the quietest to the busiest person"
      ) ?? false;

    openRowNamed("Planning the rota");
    await settle();
    const weeks =
      sidePanel()?.textContent.includes("20–40, quiet to busy week") ?? false;

    expect({ people, weeks }).toStrictEqual({ people: true, weeks: true });
  });

  it("disables Start visually while keeping it focusable with a tooltip when no AI provider is connected", async () => {
    const models = Promise.withResolvers<string[]>();
    const { sent } = await shown(
      [proposed(1, "closing the month", "workflow", 9), observed],
      undefined,
      "/brain/opportunities",
      models.promise
    );
    await settle();
    const startChat = controlNamed("Start: “Closing the month”");
    if (!(startChat instanceof HTMLButtonElement)) {
      throw new TypeError("Missing Start button");
    }
    await act(async () => {
      models.resolve([]);
      await models.promise;
    });
    await settle();
    const reason = "No AI provider connected.";
    const explore = controlNamed(
      "Explore in chat: “Exact invoices.read → … → sheets rows.add”"
    );

    expect({
      exploreDisabled: explore?.getAttribute("aria-disabled"),
      ariaDisabled: startChat.getAttribute("aria-disabled"),
      dataDisabled: startChat.dataset.disabled !== undefined,
      ariaDescription: startChat.getAttribute("aria-description"),
      nativeDisabled: startChat.disabled,
      tabIndex: startChat.tabIndex,
    }).toStrictEqual({
      exploreDisabled: "true",
      ariaDisabled: "true",
      dataDisabled: true,
      ariaDescription: null,
      nativeDisabled: false,
      tabIndex: 0,
    });

    await act(async () => {
      explore?.click();
      startChat.click();
      for (const key of ["Enter", " "]) {
        startChat.dispatchEvent(
          new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
        );
        startChat.dispatchEvent(
          new KeyboardEvent("keyup", { key, bubbles: true, cancelable: true })
        );
      }
      await Promise.resolve();
    });
    expect(sent).toHaveLength(0);

    await act(async () => {
      document.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Tab", bubbles: true })
      );
      startChat.focus();
      await Promise.resolve();
    });
    expect({
      focused: document.activeElement === startChat,
      tooltip: openTooltip()?.textContent,
      description: descriptionOf(startChat),
    }).toStrictEqual({
      focused: true,
      tooltip: reason,
      description: reason,
    });

    vi.useFakeTimers();
    onTestFinished(() => {
      vi.useRealTimers();
    });
    await act(async () => {
      startChat.blur();
      vi.advanceTimersByTime(durations.tooltipLeave + 50);
      await Promise.resolve();
    });
    expect(openTooltip()).toBeUndefined();

    await act(async () => {
      startChat.dispatchEvent(
        new PointerEvent("pointerenter", { pointerType: "mouse" })
      );
      vi.advanceTimersByTime(durations.tooltipDelay + 50);
      await Promise.resolve();
    });
    expect({
      tooltip: openTooltip()?.textContent,
      description: descriptionOf(startChat),
      ariaDisabled: controlNamed("Start: “Closing the month”")?.getAttribute(
        "aria-disabled"
      ),
    }).toStrictEqual({
      tooltip: reason,
      description: reason,
      ariaDisabled: "true",
    });
    vi.useRealTimers();
  });

  it("enables Start and starts the chat on press once models finish loading", async () => {
    const models = Promise.withResolvers<string[]>();
    const { sent, router } = await shown(
      [proposed(1, "closing the month", "workflow", 9)],
      undefined,
      "/brain/opportunities",
      models.promise
    );
    await settle();
    const before = controlNamed("Start: “Closing the month”")?.getAttribute(
      "aria-disabled"
    );
    await act(async () => {
      models.resolve(["openai/gpt-5"]);
      await models.promise;
    });
    await settle();
    const after = controlNamed("Start: “Closing the month”");
    const stateAfter = {
      dataDisabled: after?.dataset.disabled !== undefined,
      ariaDisabled: after?.getAttribute("aria-disabled"),
      ariaDescribedBy: after?.getAttribute("aria-describedby"),
    };

    act(() => {
      after?.click();
    });
    await settle();

    expect({
      before,
      stateAfter,
      sent: sent.length,
      pathname: router.state.location.pathname,
    }).toStrictEqual({
      before: "true",
      stateAfter: {
        dataDisabled: false,
        ariaDisabled: null,
        ariaDescribedBy: null,
      },
      sent: 1,
      pathname: `/chats/${sent[0]?.id}`,
    });
  });
});
