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
import type { WorkKnowledge } from "@grasp-os/shared/work-knowledge";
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
import { wordsOf } from "../../test-words.ts";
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
 * After each test: the clock real again first, so the next test never
 * inherits a faked one, whatever this one left; then, once its last act
 * has settled (test-acts.ts), the page down, whatever unmounting threw.
 */
const tornDown = async (): Promise<void> => {
  vi.useRealTimers();
  try {
    await actsEnded();
    act(() => {
      root?.unmount();
    });
  } finally {
    root = undefined;
    document.body.replaceChildren();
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

/** The service team's interviews, as core names the one source of a team's claims (`teamInterviews`): its week, never who or how many. */
const interviews: Source = {
  id: "onb-src-service",
  kind: "interview",
  title: "Interviews with Customer service",
  date: "2026-10-19",
  step: 2,
  interviewee: "employee",
  teamIds: ["team-service"],
};

/** What goes with `target`, as core says it: the statements asked about, no source. */
const goes = (target: BrainForgetTarget): BrainForgetPreview => ({
  source: null,
  statements: "statements" in target ? target.statements : [],
});

/** What a page reads from core for itself: the company's workflows as core lists them for the reader, and what Grasp knows of a piece of work. */
interface Reads {
  overview: () => Promise<WorkflowSummary[]>;
  work: (id: string) => Promise<WorkKnowledge>;
}

/** What Grasp knows of piece of work `id`, as core answers `brain.work`: nobody more to ask. */
const knownWork = async (id: string): Promise<WorkKnowledge> =>
  await Promise.resolve({
    id,
    name: id,
    sentences: [],
    confidence: "heard",
    canAskMore: false,
    moreAsked: false,
  });

/** Core out of reach, as the tab's connection fails a read: an error with no code of core's. */
const outOfReach = async (): Promise<never> =>
  await Promise.reject(new Error("No connection"));

/**
 * Core at the session over the brain `workspace`: what was asked of it to
 * take out, the brain as it holds it now, without what it took out, and
 * `back`, which answers again after core was out of reach.
 */
const fakeCore = (workspace: Workspace, reads: Partial<Reads> = {}) => {
  const forgotten: BrainForgetTarget[] = [];
  let held = workspace;
  let connected = false;
  const answered = new Set<() => void>();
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
      work: reads.work ?? knownWork,
    },
    workflows: {
      overview: reads.overview ?? (async () => await Promise.resolve([])),
    },
  };
  const core = {
    withSession: async <T,>(
      action: (given: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
    get connected() {
      return connected;
    },
    onConnected: (onAnswered: () => void) => {
      answered.add(onAnswered);
      return () => {
        answered.delete(onAnswered);
      };
    },
  };
  const back = () => {
    connected = true;
    for (const onAnswered of answered) {
      onAnswered();
    }
  };
  return { core, forgotten, held: () => held, back };
};

/** What `found` finds on the page as drawn now; a test fails at once on what is not there. */
const drawn = <T,>(found: () => T | null | undefined): T => {
  const value = found();
  if (value === null || value === undefined) {
    throw new Error("Not drawn");
  }
  return value;
};

/** Note `noteId`'s page for someone of `role`, the brain read from `workspace`, and what the page reads for itself from `reads`. */
const notePage = async (
  noteId: string,
  role: "admin" | "user",
  workspace: Workspace = testWorkspace(),
  reads: Partial<Reads> = {}
) => {
  const { core, forgotten, held, back } = fakeCore(workspace, reads);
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
  return { forgotten, back };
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

/** The company's opinions as core names their one source (`opinionsSource`): in English, whatever the reader's language, and no count of anyone. */
const opinions: Source = {
  id: companyOpinionsSourceId,
  kind: "interview",
  title: "Opinions as core worded them",
  date: "2026-10-20",
  step: 2,
};

/** An opinion across the company, as core gives one (`opinionStatements`): the company's, so no team's and no piece of work's. */
const opinion: Statement = {
  id: "onb-opinion-0123456789abcdef",
  kind: "timeSink",
  text: "Typing invoices in again by hand costs people a lot of time.",
  restsOn: "said",
  week: "2026-W43",
  sourceId: opinions.id,
  teamIds: [],
  toolIds: [],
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

/** The run's statement of the email triage: a run log, which the brain keeps no note of past step 2. */
const runStatement: Statement = {
  id: "st-run",
  kind: "timeSink",
  text: "Each new client's emails are routed by a run.",
  restsOn: "done",
  week: "2026-W38",
  sourceId: "src-runlog",
  teamIds: ["team-service"],
  toolIds: [],
  candidateId: "cand-email",
};

/** What `read` finds on note `noteId`'s page for someone of `role`, the brain read from `workspace`; the page then gone again. */
const readAs = async <T,>(
  role: "admin" | "user",
  noteId: string,
  workspace: Workspace,
  read: () => T
): Promise<T> => {
  await notePage(noteId, role, workspace);
  const found = read();
  await unmounted();
  return found;
};

/** What `read` finds on note `noteId`'s page for a member, the brain read from `workspace`; the page then gone again. */
const readOnPage = async <T,>(
  noteId: string,
  workspace: Workspace,
  read: () => T
): Promise<T> => await readAs("user", noteId, workspace, read);

/** Whether the page keeps its one heading and offers no way away to Chat: what a part that didn't load leaves it. */
const partOnly = (): boolean =>
  document.querySelectorAll("h1").length === 1 &&
  !document.body.textContent.includes("Go to Chat");

/** The fact "More people" on a piece of work's page. */
const moreVoices = () =>
  [...document.querySelectorAll("dt")].find(
    (each) => each.textContent === "More people"
  )?.nextElementSibling;

/** Try again in the fact "More people". */
const tryAgainInMoreVoices = () =>
  [...(moreVoices()?.querySelectorAll("button") ?? [])].find((each) =>
    wordsOf(each).includes("Try again")
  );

/** A frame passes, and what it drew settles: when Try again looks at what its read drew. */
const framePassed = async (): Promise<void> => {
  await acted(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    requestAnimationFrame(() => {
      resolve(true);
    });
    await promise;
    await nextTurn();
  });
};

/** Which of a team's facts its page tells. */
const teamTold = () => {
  const names = new Set(
    [...document.querySelectorAll("dt")].map((each) => each.textContent)
  );
  return {
    size: names.has("Size"),
    roles: names.has("Roles"),
    lead: names.has("Lead interviewed"),
    invited: names.has("Invited for interviews"),
  };
};

/** Whether the staff list's table has a column of roles, says of any team its roles are not listed, and says it added teams with their roles. */
const rolesColumn = () => ({
  column: [...document.querySelectorAll("th")].some(
    (each) => each.textContent === "Roles"
  ),
  notListed: document.body.textContent.includes("Not listed"),
  added: document.body.textContent.includes("teams, with their roles"),
});

/** Whether the company's page counts the invited teams interviewed. */
const countsInvited = () => document.body.textContent.includes("invited team");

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
    const workspace = withOpinion(opinion, runStatement);
    // An opinion is no piece of work's: it shows on the page of its source.
    const said = await readOnPage(companyOpinionsSourceId, workspace, () =>
      markerOf(opinion.id)
    );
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
    // The finance team's statement of the report, beside what is still below the floor.
    const claimed: Workspace = {
      ...below,
      statements: [
        ...below.statements,
        {
          id: "st-report-monday",
          kind: "timeSink",
          text: "The report is put together by hand each Monday.",
          restsOn: "said",
          week: "2026-W43",
          sourceId: "src-desk",
          teamIds: ["team-finance"],
          toolIds: [],
          candidateId: "cand-report",
        },
      ],
    };
    // The procedure's rule of the email triage: written, and no team's.
    const workspace = testWorkspace();
    const untold: Workspace = {
      ...workspace,
      statements: [
        ...workspace.statements,
        {
          id: "st-procedure-rule",
          kind: "rule",
          text: "A tagged email is answered within a working day.",
          restsOn: "written",
          week: "2026-W40",
          sourceId: "src-procedure",
          teamIds: [],
          toolIds: [],
          candidateId: "cand-email",
        },
      ],
    };

    expect({
      all: await readOnPage("cand-email", testWorkspace(), whoSaid),
      untold: await readOnPage("cand-email", untold, whoSaid),
      none: await readOnPage("cand-report", below, whoSaid),
      some: await readOnPage("cand-report", claimed, whoSaid),
    }).toStrictEqual({
      all: {
        fact: "Beside each statement: its teams, and the speaker's role where five or more people in their team hold it.",
        floor: false,
      },
      untold: {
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

  it("names in its history a source the brain keeps no note of, without a link to where it would be", async () => {
    const workspace = testWorkspace();
    const moments = await readOnPage(
      "cand-email",
      { ...workspace, statements: [...workspace.statements, runStatement] },
      () =>
        [...document.querySelectorAll("li")]
          .filter((each) =>
            each.textContent.includes("Came up in Run log, client onboarding")
          )
          .map((each) => each.querySelectorAll("a").length)
    );

    expect(moments).toStrictEqual([0]);
  });

  it("says in its fact, as a part of the page, that whether more people are asked didn't load, and asks core again from there", async () => {
    let refused = true;
    await notePage("cand-email", "admin", testWorkspace(), {
      work: async (id) =>
        refused
          ? await Promise.reject(
              Object.assign(new Error("Not now"), { code: "forbidden" })
            )
          : { ...(await knownWork(id)), moreAsked: true },
    });
    await settled();
    const failed = {
      inFact: moreVoices()?.querySelector('[data-slot="part-failed"]') !== null,
      partOnly: partOnly(),
    };
    refused = false;
    await press(tryAgainInMoreVoices());
    // Try again looks at what its read drew a frame later: settled here, not in the next test.
    await framePassed();

    expect({ failed, again: moreVoices()?.textContent }).toStrictEqual({
      failed: { inFact: true, partOnly: true },
      again: "More people are asked about it in the next interviews.",
    });
  });

  it("says Not loaded when whether more people are asked fails again, and never Loaded", async () => {
    await notePage("cand-email", "admin", testWorkspace(), {
      work: async () =>
        await Promise.reject(
          Object.assign(new Error("Not now"), { code: "forbidden" })
        ),
    });
    await settled();
    const shown = new Set<string>();
    const watch = new MutationObserver(() => {
      for (const each of moreVoices()?.querySelectorAll("button") ?? []) {
        shown.add(wordsOf(each));
      }
    });
    watch.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      characterData: true,
    });
    await press(tryAgainInMoreVoices());
    await framePassed();
    watch.disconnect();

    expect({
      now: [...(moreVoices()?.querySelectorAll("button") ?? [])].map(wordsOf),
      saidLoaded: shown.has("Loaded"),
    }).toStrictEqual({ now: ["Not loaded"], saidLoaded: false });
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

/** The test company with its mortgage handover told once: by the mortgage team alone. */
const handoverToldOnce = (): Workspace => {
  const workspace = testWorkspace();
  return {
    ...workspace,
    statements: workspace.statements.filter(
      (each) => each.id !== "st-handover-onboarding"
    ),
  };
};

/** `workspace` as core sends it to a member (brain-rpc.ts): no company sector or size, and no team's lead, roles or invitation, which are the onboarding's and an admin's alone. */
const asMember = (workspace: Workspace): Workspace => ({
  ...workspace,
  company: { ...workspace.company, sector: "", people: 0 },
  vision: { ...workspace.vision, inviteTeamIds: [] },
  teams: workspace.teams.map((team) => ({
    ...team,
    counts: team.counts.map(({ roles: _admins, ...count }) => count),
    stakeholders: [],
  })),
});

describe("a team's page", () => {
  beforeEach(actsBegin);

  afterEach(tornDown);

  it("tells an admin of a team's roles, its lead's interview and whether it is invited, and a member none of it, which core keeps for admins, rather than saying no", async () => {
    expect({
      admin: await readAs("admin", "team-service", testWorkspace(), teamTold),
      member: await readOnPage(
        "team-service",
        asMember(testWorkspace()),
        teamTold
      ),
    }).toStrictEqual({
      admin: { size: true, roles: true, lead: true, invited: true },
      member: { size: true, roles: false, lead: false, invited: false },
    });
  });

  it("lists the staff list's roles for an admin, and leaves them out for a member, whom core tells none: no column saying Not listed for every team, nor teams added with their roles", async () => {
    expect({
      admin: await readAs(
        "admin",
        "src-directory",
        testWorkspace(),
        rolesColumn
      ),
      member: await readOnPage(
        "src-directory",
        asMember(testWorkspace()),
        rolesColumn
      ),
    }).toStrictEqual({
      // The roster gives some teams no titles: for an admin that is so.
      admin: { column: true, notListed: true, added: true },
      member: { column: false, notListed: false, added: false },
    });
  });

  it("says a team's lead was interviewed though the lead is no longer on the staff list", async () => {
    const workspace = testWorkspace();
    const leadGone: Workspace = {
      ...workspace,
      teams: workspace.teams.map((team) =>
        team.id === "team-mortgage" ? { ...team, stakeholders: [] } : team
      ),
    };

    await expect(
      readAs(
        "admin",
        "team-mortgage",
        leadGone,
        () =>
          [...document.querySelectorAll("dt")].find(
            (each) => each.textContent === "Lead interviewed"
          )?.nextElementSibling?.textContent
      )
    ).resolves.toBe("Yes");
  });

  it("counts on the company's page the invited teams interviewed for an admin, and for a member, whom core tells of no invitation, not as none of none", async () => {
    expect({
      admin: await readAs("admin", "company", testWorkspace(), countsInvited),
      member: await readOnPage(
        "company",
        asMember(testWorkspace()),
        countsInvited
      ),
    }).toStrictEqual({ admin: true, member: false });
  });

  it("says what was said of each handover, quoted once, and who told it: both teams, or the team whose conversation it was said in", async () => {
    const work =
      "Handing a signed mortgage file from advice to client onboarding without retyping it";

    expect({
      both: await readOnPage("team-mortgage", testWorkspace(), handovers),
      one: await readOnPage("team-mortgage", handoverToldOnce(), handovers),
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
    });
  });
});

/** A team's claim, as core gives one (`claimStatements`): the team's, citing its interviews, and no piece of work's. */
const claim: Statement = {
  id: "onb-claim-0123456789abcdef0123456789abcdef",
  kind: "tool",
  text: "Tickets come in through Zendesk.",
  restsOn: "said",
  week: "2026-W43",
  sourceId: interviews.id,
  teamIds: ["team-service"],
  toolIds: [],
};

/** The test company with the service team's claim and a company's opinion, each with its source. */
const withClaims = (): Workspace => {
  const workspace = withOpinion(opinion, claim);
  return { ...workspace, sources: [...workspace.sources, interviews] };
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
    // Each where core's records put it: a claim on its team's interviews, an opinion on its source, a statement of the brain's own on its piece of work.
    expect({
      claim: await readAs("admin", interviews.id, withClaims(), () =>
        line(claim.id)
      ),
      opinion: await readAs(
        "admin",
        companyOpinionsSourceId,
        withClaims(),
        () => line(opinion.id)
      ),
      own: await readAs("admin", "cand-email", withClaims(), () =>
        line("st-inbox")
      ),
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
  const part = document.querySelector('[data-slot="part-failed"]');
  return {
    // In its section, as a part of the page that did load: no heading of a page's own, nor its way to Chat.
    failed:
      part?.textContent.includes(
        "The workflows linked to this goal didn't load"
      ) === true && partOnly(),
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

  it("says where a goal was reworded as removed from the brain, and of the workflows serving it how many the reader has no role in; out of reach, it says so in their place and reads them again once core answers", async () => {
    const linked = ["wf-numbers", "wf-reminders"];
    await notePage("goal-numbers", "user", numbersGoal(linked));
    await settled();
    const noneNamed = serving();
    await unmounted();
    let reachable = false;
    const { back } = await notePage(
      "goal-numbers",
      "user",
      numbersGoal(linked),
      {
        overview: async () =>
          reachable ? await Promise.resolve([]) : await outOfReach(),
      }
    );
    await settled();
    const failed = serving();
    reachable = true;
    await acted(async () => {
      back();
      await Promise.resolve();
    });
    await settled();

    expect({ noneNamed, failed, back: serving() }).toStrictEqual({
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
      back: {
        failed: false,
        noRole: ["2 workflows you have no role in serve it."],
        reworded: { named: true, links: ["/brain/src-board-checkin"] },
      },
    });
  });
});
