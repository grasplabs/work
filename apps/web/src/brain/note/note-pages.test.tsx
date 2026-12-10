// @vitest-environment happy-dom
import { setImmediate as nextTurn } from "node:timers/promises";

import type {
  BrainForgetPreview,
  BrainForgetTarget,
  Source,
  Statement,
  Workspace,
} from "@grasp-os/shared/brain";
import { companyOpinionsSourceId } from "@grasp-os/shared/brain-records";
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
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { Route as noteRoute } from "../../routes/_shell.brain.$noteId.tsx";
import { acted, actsBegin, actsEnded } from "../../test-acts.ts";
import { buildBrain } from "../brain.ts";
import { testWorkspace } from "../test-workspace.ts";

// A note's page as the brain's route draws it, for a member or an admin
// of the company, against core faked at the session: what each row of
// what was said shows, as far as core ties it to its source, and how an
// admin takes a statement out of the brain (forget.tsx).

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The page's own code, which its route's component brings in a file of
// its own (the router plugin's code splitting): fetched while this file
// loads, before any hook or test runs, so none of the time one is given
// goes to it, however busy the machine is.
await noteRoute.options.component?.preload?.();

let root: Root | undefined;

/** Takes the page down, as a test does between two of its pages. */
const unmounted = async (): Promise<void> => {
  await acted(async () => {
    root?.unmount();
    await Promise.resolve();
  });
  root = undefined;
  document.body.replaceChildren();
};

/**
 * After each test, once its last act has settled (test-acts.ts): the page
 * down, and the clock real again, each step whatever the one before threw.
 */
const tornDown = async (): Promise<void> => {
  await actsEnded();
  try {
    act(() => {
      root?.unmount();
    });
  } finally {
    root = undefined;
    document.body.replaceChildren();
    vi.useRealTimers();
  }
};

/** `workspace` as core sends it while the weekly report's piece of work is below the floor: its statements tied to no source and no team. */
const reportBelowFloor = (workspace: Workspace): Workspace => ({
  ...workspace,
  statements: workspace.statements.map((each): Statement => {
    if (each.candidateId !== "cand-report") {
      return each;
    }
    const { sourceId: _withheld, ...rest } = each;
    return { ...rest, teamIds: [] };
  }),
});

/** A source as the onboarding names one, for a team's claims. */
const interviews: Source = {
  id: "onb-src-ops",
  kind: "interview",
  title: "Interviews with Ops",
  date: "2026-10-20",
  how: "7 people",
};

/** What goes with `target`, as core says it: the statements asked about, no source. */
const goes = (target: BrainForgetTarget): BrainForgetPreview => ({
  source: null,
  statements: "statements" in target ? target.statements : [],
});

/** The company's workflows as core lists them for the reader. */
type Overview = () => Promise<WorkflowSummary[]>;

/**
 * Core at the session over the brain `workspace`: what was asked of it to
 * take out, and the brain as it holds it now, without what it took out.
 */
const fakeCore = (
  workspace: Workspace,
  overview: Overview = async () => await Promise.resolve([])
) => {
  const forgotten: BrainForgetTarget[] = [];
  let held = workspace;
  const session = {
    brain: {
      forgetPreview: async (
        target: BrainForgetTarget
      ): Promise<BrainForgetPreview> => await Promise.resolve(goes(target)),
      forget: async (
        target: BrainForgetTarget
      ): Promise<BrainForgetPreview> => {
        forgotten.push(target);
        const gone = new Set("statements" in target ? target.statements : []);
        held = {
          ...held,
          statements: held.statements.filter(({ id }) => !gone.has(id)),
        };
        return await Promise.resolve(goes(target));
      },
      work: async (id: string) =>
        await Promise.resolve({
          id,
          name: id,
          sentences: [],
          confidence: "heard" as const,
          canAskMore: false,
          moreAsked: false,
        }),
    },
    workflows: { overview },
  };
  const core = {
    withSession: async <T,>(
      action: (given: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  return { core, forgotten, held: () => held };
};

/** What `found` finds on the page as drawn now; a test fails at once on what is not there. */
const drawn = <T,>(found: () => T | null | undefined): T => {
  const value = found();
  if (value === null || value === undefined) {
    throw new Error("Not drawn");
  }
  return value;
};

/** Note `noteId`'s page for someone of `role`, the brain read from `workspace`, and the company's workflows from `overview`. */
const notePage = async (
  noteId: string,
  role: "admin" | "user",
  workspace: Workspace = testWorkspace(),
  overview?: Overview
) => {
  const { core, forgotten, held } = fakeCore(workspace, overview);
  const top = createRootRoute({ component: Outlet });
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { userId: "me", role } }),
    component: Outlet,
  });
  // The brain as its layout reads it: again once something was taken out.
  const brain = createRoute({
    getParentRoute: () => shell,
    path: "brain",
    loader: () => ({
      state: "ready" as const,
      data: { workspace: held(), brain: buildBrain(held()) },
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
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([brain.addChildren([noteRoute.update(placed)])]),
    ]),
    history: createMemoryHistory({ initialEntries: [`/brain/${noteId}`] }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await acted(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  drawn(() => document.querySelector("article h1"));
  return { forgotten };
};

/** Lets what was started settle: core's answers, and what they render. */
const settled = async (): Promise<void> => {
  await acted(async () => {
    await nextTurn();
  });
};

/** `seconds` pass, one at a time: the countdown sets its next second once the last one rendered. */
const secondsPass = async (seconds: number): Promise<void> => {
  if (seconds === 0) {
    return;
  }
  await acted(async () => {
    await vi.advanceTimersByTimeAsync(1000);
  });
  await settled();
  await secondsPass(seconds - 1);
};

/** Clicks `element`, as a press does. */
const press = async (element: Element | null | undefined): Promise<void> => {
  if (!(element instanceof HTMLElement)) {
    throw new TypeError("Nothing to press");
  }
  await acted(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};

/** The row of statement `id`. */
const row = (id: string): HTMLElement => {
  const found = document.querySelector<HTMLElement>(`[data-statement="${id}"]`);
  if (found === null) {
    throw new Error(`No row for ${id}`);
  }
  return found;
};

/** Each statement's row: whether it has the menu to remove it. */
const menus = () =>
  [...document.querySelectorAll<HTMLElement>("[data-statement]")].map(
    (line) =>
      line.querySelector('button[aria-label="More for this statement"]') !==
      null
  );

/** The button saying `words`. */
const button = (words: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("button")].find(
    (each) => each.textContent.trim() === words
  );

/** Opens statement `id`'s menu and asks to remove it: the question, once core said what goes. */
const askToRemove = async (id: string): Promise<Element> => {
  await press(
    row(id).querySelector('button[aria-label="More for this statement"]')
  );
  await press(
    drawn(() =>
      [...document.querySelectorAll('[role="menuitem"]')].find(
        (each) => each.textContent.trim() === "Remove from the brain"
      )
    )
  );
  // Asked once core said what goes with it: its answer that removes it is then pressable.
  drawn(() =>
    [...document.querySelectorAll("button")].find(
      (each) => each.textContent.trim() === "Remove it" && !each.disabled
    )
  );
  return drawn(() => document.querySelector('[role="alertdialog"]'));
};

/** What the marker under statement `id` says, and where its links go. */
const markerOf = (id: string) => {
  const marker = row(id).querySelector("p:last-of-type");
  return {
    text: marker?.textContent ?? "",
    links: [...(marker?.querySelectorAll("a") ?? [])].map((link) =>
      link.getAttribute("href")
    ),
  };
};

/** The company's opinions as core names their one source: in English, whatever the reader's language. */
const opinions: Source = {
  id: companyOpinionsSourceId,
  kind: "interview",
  title: "Opinions as core worded them",
  date: "2026-10-20",
  how: "Interviews",
};

/** An opinion across the company on the service team's email triage: the company's, so no team's. */
const opinion: Statement = {
  id: "onb-opinion-0123456789abcdef",
  kind: "timeSink",
  text: "Typing invoices in again by hand costs people a lot of time.",
  restsOn: "said",
  week: "2026-W43",
  sourceId: opinions.id,
  teamIds: [],
  toolIds: [],
  candidateId: "cand-email",
};

/** The test company with `added` statements, and the opinions' source. */
const withOpinion = (...added: Statement[]): Workspace => {
  const workspace = testWorkspace();
  return {
    ...workspace,
    sources: [...workspace.sources, opinions],
    statements: [...workspace.statements, ...added],
  };
};

/** What `read` finds on note `noteId`'s page for a member, the brain read from `workspace`; the page then gone again. */
const readOnPage = async <T,>(
  noteId: string,
  workspace: Workspace,
  read: () => T
): Promise<T> => {
  await notePage(noteId, "user", workspace);
  const found = read();
  await unmounted();
  return found;
};

/** The fact "Who said it", and whether the note above the statements says why some name nobody. */
const whoSaid = () => ({
  fact: [...document.querySelectorAll("dt")].find(
    (each) => each.textContent === "Who said it"
  )?.nextElementSibling?.textContent,
  floor: document.body.textContent.includes(
    "Some of these show no team and no source yet."
  ),
});

describe("a note's page", () => {
  beforeEach(actsBegin);

  afterEach(tornDown);

  it("offers the company's admins a menu on each statement to remove it, and members none", async () => {
    await notePage("cand-email", "admin");
    const admin = menus();
    await unmounted();
    await notePage("cand-email", "user");

    expect({ admin, member: menus() }).toStrictEqual({
      admin: [true, true, true, true],
      member: [false, false, false, false],
    });
  });

  it("asks before removing a statement, quoting it and naming its source and every note it is shown on", async () => {
    await notePage("cand-email", "admin");
    const question = await askToRemove("st-inbox");
    const text = question.textContent;

    expect({
      title: question.querySelector("h2")?.textContent,
      quoted: text.includes(
        "“About 600 emails a week land in one shared inbox, and every one is routed by hand”"
      ),
      named: [
        "Interview with customer service",
        "Email triage",
        "Customer service",
        "Outlook",
      ].filter((title) => !text.includes(title)),
    }).toStrictEqual({
      title: "Remove this statement from the brain?",
      quoted: true,
      named: [],
    });
  });

  it("names no source in the question below the floor, only that it came from a conversation", async () => {
    await notePage("cand-report", "admin", reportBelowFloor(testWorkspace()));
    const question = await askToRemove("st-report");
    const text = question.textContent;

    expect({
      conversation: text.includes("A conversation"),
      source: text.includes("Interview with finance"),
    }).toStrictEqual({ conversation: true, source: false });
  });

  it("takes a statement out five seconds after the yes, the page then read without it, and not at all when undone", async () => {
    const { forgotten } = await notePage("cand-email", "admin");
    const shown = () => ({
      asked: [...forgotten],
      rows: document.querySelectorAll("[data-statement]").length,
      inbox: document.querySelector('[data-statement="st-inbox"]') !== null,
    });
    const before = shown();
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await askToRemove("st-inbox");
    await press(button("Remove it"));
    await press(button("Undo"));
    await secondsPass(6);
    const undone = shown();
    await askToRemove("st-inbox");
    await press(button("Remove it"));
    await secondsPass(6);

    expect({ before, undone, removed: shown() }).toStrictEqual({
      before: { asked: [], rows: before.rows, inbox: true },
      undone: { asked: [], rows: before.rows, inbox: true },
      removed: {
        asked: [{ statements: ["st-inbox"] }],
        rows: before.rows - 1,
        inbox: false,
      },
    });
  });

  it("shows a statement's team and source once core ties it to them, and neither below the floor", async () => {
    await notePage("cand-email", "user");
    const tied = markerOf("st-inbox");
    await unmounted();
    await notePage("cand-report", "user", reportBelowFloor(testWorkspace()));
    const below = markerOf("st-report");

    expect({
      tied: {
        team: tied.text.includes("Customer service"),
        links: tied.links,
      },
      below: {
        team: below.text.includes("Finance"),
        links: below.links,
        floor: document.body.textContent.includes(
          "Some of these show no team and no source yet."
        ),
      },
    }).toStrictEqual({
      tied: { team: true, links: ["/brain/src-service#st-inbox"] },
      below: { team: false, links: [], floor: true },
    });
  });

  it("names the speaker's role only beside their own team, and each source as the brain names it: in the reader's words, or by its title alone where the brain keeps no note of it", async () => {
    const workspace = withOpinion(opinion, {
      id: "st-run",
      kind: "timeSink",
      text: "Each new client's emails are routed by a run.",
      restsOn: "done",
      week: "2026-W38",
      sourceId: "src-runlog",
      teamIds: ["team-service"],
      toolIds: [],
      candidateId: "cand-email",
    });
    await notePage("cand-email", "user", {
      ...workspace,
      // Said by someone on the service desk, a role fourteen in customer service hold, of mortgage advice first.
      statements: workspace.statements.map((each) =>
        each.id === "st-sorting"
          ? { ...each, teamIds: ["team-mortgage", "team-service"] }
          : each
      ),
    });
    const sorting = markerOf("st-sorting");
    const said = markerOf(opinion.id);
    const run = markerOf("st-run");

    expect({
      who: sorting.text.includes(
        "Mortgage advice and Service desk in Customer service"
      ),
      opinions: {
        named: said.text.includes("What people across the company say"),
        links: said.links,
      },
      run: {
        named: run.text.includes("Run log, client onboarding"),
        links: run.links,
      },
    }).toStrictEqual({
      who: true,
      opinions: {
        named: true,
        links: [`/brain/${companyOpinionsSourceId}#${opinion.id}`],
      },
      run: { named: true, links: [] },
    });
  });

  it("says beside how many statements who said it stands, as their rows show it, and why only where some show nobody", async () => {
    const below = reportBelowFloor(testWorkspace());
    // The finance team's claim of the report, beside what is still below the floor.
    const claimed: Workspace = {
      ...below,
      sources: [...below.sources, interviews],
      statements: [
        ...below.statements,
        {
          id: "onb-st-0123456789abcdef0123456789abcdef",
          kind: "timeSink",
          text: "The report is put together by hand each Monday.",
          restsOn: "said",
          week: "2026-W43",
          sourceId: interviews.id,
          teamIds: ["team-finance"],
          toolIds: [],
          candidateId: "cand-report",
        },
      ],
    };

    expect({
      all: await readOnPage("cand-email", testWorkspace(), whoSaid),
      opinion: await readOnPage("cand-email", withOpinion(opinion), whoSaid),
      none: await readOnPage("cand-report", below, whoSaid),
      some: await readOnPage("cand-report", claimed, whoSaid),
    }).toStrictEqual({
      all: {
        fact: "Beside each statement: its teams, and the speaker's role where five or more people in their team hold it.",
        floor: false,
      },
      opinion: {
        fact: "Beside each statement a team told: its teams, and the speaker's role where five or more people in their team hold it.",
        floor: false,
      },
      none: { fact: "Not beside any statement yet.", floor: true },
      some: {
        fact: "Beside some statements so far: their teams, and the speaker's role where five or more people in their team hold it.",
        floor: true,
      },
    });
  });

  it("says a piece of work still waits without a count of the conversations that told it", async () => {
    await notePage("cand-report", "user", reportBelowFloor(testWorkspace()));
    const trust = [...document.querySelectorAll("article header p")].find(
      (each) => each.textContent.includes("Still waiting")
    );

    expect({
      shown: trust !== undefined,
      numbers: trust?.textContent.match(/\d/gu) ?? [],
    }).toStrictEqual({ shown: true, numbers: [] });
  });
});

/** Each handover on the page: the piece of work, what was said of it, and who told it. */
const handovers = () =>
  [...document.querySelectorAll<HTMLElement>("#team-handovers li")].map(
    (each) => ({
      work: each.querySelector("a")?.textContent,
      said: each.firstElementChild?.lastElementChild?.textContent,
      told: each.lastElementChild?.textContent,
    })
  );

/** The test company with its mortgage handover told once, by `id`: a statement of its own, or a team's claim. */
const handoverToldOnce = (id: string): Workspace => {
  const workspace = testWorkspace();
  return {
    ...workspace,
    statements: workspace.statements.flatMap((each) => {
      if (each.id === "st-handover-onboarding") {
        return [];
      }
      return each.id === "st-handover-mortgage" ? [{ ...each, id }] : [each];
    }),
  };
};

describe("a team's page", () => {
  beforeEach(actsBegin);

  afterEach(tornDown);

  it("says what was said of each handover, quoted once and a team's claim not at all, and who told it: both teams, or the team whose conversation it was said in", async () => {
    const work =
      "Handing a signed mortgage file from advice to client onboarding without retyping it";

    expect({
      both: await readOnPage("team-mortgage", testWorkspace(), handovers),
      one: await readOnPage(
        "team-mortgage",
        handoverToldOnce("st-handover-mortgage"),
        handovers
      ),
      claim: await readOnPage(
        "team-mortgage",
        handoverToldOnce("onb-st-0123456789abcdef0123456789abcdef"),
        handovers
      ),
    }).toStrictEqual({
      both: [
        {
          work,
          said: "“We hand the signed file to client onboarding by email”",
          told: "Told by both teams",
        },
      ],
      one: [
        {
          work,
          said: "“We hand the signed file to client onboarding by email”",
          told: "Told by Mortgage advice",
        },
      ],
      claim: [
        {
          work,
          said: "We hand the signed file to client onboarding by email",
          told: "Told by Mortgage advice",
        },
      ],
    });
  });
});

/** The service team's email triage, with a team's claim, a company's opinion and an admin's own statement added. */
const withClaims = (): Workspace => {
  const workspace = testWorkspace();
  const said = (
    id: string,
    kind: Statement["kind"],
    text: string
  ): Statement => ({
    id,
    kind,
    text,
    restsOn: "said",
    week: "2026-W43",
    sourceId: interviews.id,
    teamIds: ["team-service"],
    toolIds: [],
    candidateId: "cand-email",
  });
  return {
    ...workspace,
    sources: [...workspace.sources, interviews],
    statements: [
      ...workspace.statements,
      said(
        "onb-st-0123456789abcdef0123456789abcdef",
        "tool",
        "Tickets come in through Zendesk."
      ),
      {
        ...said(
          "onb-opinion-0123456789abcdef",
          "timeSink",
          "Typing invoices in again by hand costs people a lot of time."
        ),
        teamIds: [],
      },
    ],
  };
};

/** What the row of statement `id` says: its words, its basis, and whether it has the menu to remove it. */
const line = (id: string) => ({
  words: row(id).querySelector("p")?.textContent,
  team: row(id).textContent.includes(
    "How the team works, as its people told it"
  ),
  company: row(id).textContent.includes(
    "Said by five or more people across the company"
  ),
  menu:
    row(id).querySelector('button[aria-label="More for this statement"]') !==
    null,
});

describe("what a note's page says of the interviews", () => {
  beforeEach(actsBegin);

  afterEach(tornDown);

  it("reads a team's claim as how the team works and an opinion as the company's, never quoted, and offers to remove neither", async () => {
    await notePage("cand-email", "admin", withClaims());
    expect({
      claim: line("onb-st-0123456789abcdef0123456789abcdef"),
      opinion: line("onb-opinion-0123456789abcdef"),
      own: line("st-inbox"),
    }).toStrictEqual({
      claim: {
        words: "Tickets come in through Zendesk.",
        team: true,
        company: false,
        menu: false,
      },
      opinion: {
        words: "Typing invoices in again by hand costs people a lot of time.",
        team: false,
        company: true,
        menu: false,
      },
      own: {
        words:
          "“About 600 emails a week land in one shared inbox, and every one is routed by hand”",
        team: false,
        company: false,
        menu: true,
      },
    });
  });
});

/** The test company with goal `goal-numbers` serving the company's workflows `workflows`, and the check-in it was reworded in taken out, as core sends a removed source. */
const numbersGoal = (workflows: string[]): Workspace => {
  const workspace = testWorkspace();
  return {
    ...workspace,
    sources: workspace.sources.map((each) =>
      each.id === "src-board-checkin"
        ? {
            id: each.id,
            kind: each.kind,
            title: "",
            date: each.date,
            removedAt: "2026-11-30",
          }
        : each
    ),
    goals: workspace.goals.map((goal) =>
      goal.id === "goal-numbers" ? { ...goal, workflows } : goal
    ),
  };
};

/** What the goal's page says of the workflows that serve it, and the fact of where it was reworded. */
const serving = () => {
  const fact = [...document.querySelectorAll("dt")].find(
    (each) => each.textContent === "Reworded in"
  )?.nextElementSibling;
  return {
    failed: document.body.textContent.includes(
      "The workflows linked to this goal didn't load"
    ),
    noRole: [...document.querySelectorAll("p")]
      .map((each) => each.textContent)
      .filter((text) => text.includes("no role in")),
    reworded: {
      named: fact?.textContent.includes("Removed from the brain"),
      links: [...(fact?.querySelectorAll("a") ?? [])].map((link) =>
        link.getAttribute("href")
      ),
    },
  };
};

describe("a goal's page", () => {
  beforeEach(actsBegin);

  afterEach(tornDown);

  it("says where a goal was reworded as removed from the brain, and of the workflows serving it how many the reader has no role in, never when they didn't load", async () => {
    const linked = ["wf-numbers", "wf-reminders"];
    await notePage("goal-numbers", "user", numbersGoal(linked));
    await settled();
    const noneNamed = serving();
    await unmounted();
    await notePage(
      "goal-numbers",
      "user",
      numbersGoal(linked),
      async () => await Promise.reject(new Error("The list was refused."))
    );
    await settled();

    expect({ noneNamed, failed: serving() }).toStrictEqual({
      noneNamed: {
        failed: false,
        noRole: ["2 workflows you have no role in serve it."],
        reworded: { named: true, links: ["/brain/src-board-checkin"] },
      },
      failed: {
        failed: true,
        noRole: [],
        reworded: { named: true, links: ["/brain/src-board-checkin"] },
      },
    });
  });
});
