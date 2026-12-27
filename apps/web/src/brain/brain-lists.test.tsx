// @vitest-environment happy-dom
import type { Workspace } from "@grasp-os/shared/brain";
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
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { messages as german } from "../locales/de/messages.po";
import { Route as sectionRoute } from "../routes/_shell.brain.sections.$sectionId.tsx";
import { Route as brainRoute } from "../routes/_shell.brain.tsx";
import { untilShown } from "../testing/test-dom.ts";
import { buildBrain } from "./brain.ts";
import { testWorkspace } from "./test-workspace.ts";

// The Brain's five lists as a person reads and uses them, through the real
// page: each list's groups, rows and columns for the small made-up bank;
// the page's count equal to the rows it shows; the search and the filter,
// kept in the address so a reload keeps them; None yet where there is
// nothing to count; the Vision list's address going to the Vision page;
// what a member reads; and the tools Grasp can reach, and those a question
// still open names.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The pages' own code, which their routes' components bring in files of their
// own (the router plugin's code splitting): fetched while this file loads,
// before any hook or test runs, so none of the time one is given goes to it.
await brainRoute.options.component?.preload?.();
await sectionRoute.options.component?.preload?.();

let root: Root | undefined;

/** The test company, with a question about a tool alone. */
const withToolQuestion = (): Workspace => {
  const ws = testWorkspace();
  return {
    ...ws,
    gaps: [
      ...ws.gaps,
      {
        id: "gap-crm-allowed",
        question: "May the CRM hold customers' complaints?",
        owner: "Head of IT",
        sourceId: "src-service",
        about: ["tool-crm"],
      },
    ],
  };
};

/** The test company with a piece of work no team is named for yet, and a question still open about it. */
const withWorkOfNoTeam = (): Workspace => {
  const ws = testWorkspace();
  return {
    ...ws,
    candidates: [
      ...ws.candidates,
      { id: "cand-archive", name: "Archiving closed files" },
    ],
    gaps: [
      ...ws.gaps,
      {
        id: "gap-archive",
        question: "How long are closed files kept?",
        owner: "Head of compliance",
        sourceId: "src-service",
        about: ["cand-archive"],
      },
    ],
  };
};

/** The test company with a team nobody has heard yet, in the back office. */
const withWaitingTeam = (): Workspace => {
  const ws = testWorkspace();
  return {
    ...ws,
    teams: [
      ...ws.teams,
      {
        id: "team-legal",
        name: "Legal",
        sourceId: "src-directory",
        counts: [{ sourceId: "src-directory", date: "2026-08-20", people: 3 }],
        stakeholders: [],
      },
    ],
    teamGroups: ws.teamGroups.map((group) =>
      group.id === "group-back"
        ? { ...group, teamIds: [...group.teamIds, "team-legal"] }
        : group
    ),
  };
};

/**
 * The test company as a member reads it (apps/core/src/brain/workspace.ts): the teams as the admin
 * confirmed them, with no lead and no one invited; the groups naming only the reader's team; and
 * not the drawn workflow of email triage, which isn't shared with them.
 */
const asMember = (): Workspace => {
  const ws = withToolQuestion();
  return {
    ...ws,
    vision: { ...ws.vision, inviteTeamIds: [] },
    teams: ws.teams.map((team) => ({
      ...team,
      stakeholders: [],
      counts: team.counts.map(({ roles: _roles, ...count }) => count),
    })),
    teamGroups: ws.teamGroups.filter((group) => group.id === "group-front"),
    workflows: ws.workflows.filter((flow) => flow.id !== "email-triage"),
  };
};

/** Someone signed in as `role`. */
const shellFor = (role: "admin" | "user") => ({
  identity: { userId: "me", role },
});

/** The Brain's lists at `start`, from `workspace`, for someone of `role`. */
const listOn = async (
  start: string,
  workspace: Workspace,
  role: "admin" | "user" = "admin"
) => {
  const top = createRootRoute({
    component: () => (
      <SidebarProvider>
        <Outlet />
      </SidebarProvider>
    ),
  });
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => shellFor(role),
  });
  const brainAt = {
    path: "brain",
    getParentRoute: () => shell,
    loader: () => ({
      state: "ready" as const,
      data: { workspace, brain: buildBrain(workspace) },
    }),
  };
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const placed = brainAt as Parameters<typeof brainRoute.update>[0];
  const brain = brainRoute.update(placed);
  const sectionAt = {
    path: "sections/$sectionId",
    getParentRoute: () => brain,
  };
  // SAFETY: as above.
  const section = sectionRoute.update(
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    sectionAt as Parameters<typeof sectionRoute.update>[0]
  );
  // A note's page, where a row and the Vision list's old address lead: its id is all it shows.
  const note = createRoute({
    getParentRoute: () => brain,
    path: "$noteId",
    component: () => <p data-note-page="">{note.useParams().noteId}</p>,
  });
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([brain.addChildren([section, note])]),
    ]),
    history: createMemoryHistory({ initialEntries: [start] }),
    context: { core: {} },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  return router;
};

/** The list's table as read: a group's heading as `# name count`, a row as its cells' words. */
const listRead = (): string[] =>
  [...document.querySelectorAll<HTMLTableRowElement>("table tbody tr")].map(
    (row) => {
      const cells = [...row.cells].map((cell) =>
        cell.textContent.replaceAll(/\s+/gu, " ").trim()
      );
      return row.querySelector("a[data-row-target]") === null
        ? `# ${cells.join(" | ")}`
        : cells.join(" | ");
    }
  );

/** The rows alone, without the groups' headings. */
const rowsShown = (): number =>
  document.querySelectorAll("table tbody tr:has(a[data-row-target])").length;

/** The columns' names. */
const headsRead = (): string[] =>
  [...document.querySelectorAll("table thead th")].map((head) =>
    head.textContent.trim()
  );

/** The count beside the page's title. */
const countShown = (): number =>
  Number(
    document
      .querySelector("h1")
      ?.parentElement?.parentElement?.textContent.match(/\d+/u)?.[0]
  );

/** The filter's choices, each with its count, and which is pressed. */
const filterRead = (): string[] =>
  [...document.querySelectorAll<HTMLButtonElement>("[role=group] button")].map(
    (choice) =>
      `${choice.getAttribute("aria-pressed") === "true" ? "*" : ""}${choice.textContent.replaceAll(/\s+/gu, " ").trim()}`
  );

/** Presses the filter's choice that starts with `label`. */
const choose = async (label: string) => {
  const choice = [
    ...document.querySelectorAll<HTMLButtonElement>("[role=group] button"),
  ].find((button) => button.textContent.startsWith(label));
  if (choice === undefined) {
    throw new Error(`No choice ${label}`);
  }
  await act(async () => {
    choice.click();
    await Promise.resolve();
  });
};

/** Types `words` into the list's search. */
const type = async (words: string) => {
  const box = document.querySelector<HTMLInputElement>("input[type=search]");
  if (box === null) {
    throw new Error("No search");
  }
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(box, words);
    box.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

/** What the list's search holds. */
const searched = (): string | undefined =>
  document.querySelector<HTMLInputElement>("input[type=search]")?.value;

describe("the Brain's lists", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    i18n.loadAndActivate({ locale: "en", messages: {} });
  });

  it("shows the teams under their groups, each with its state, its work, its tools and its questions still open, counting the rows it shows", async () => {
    await listOn("/brain/sections/teams", withWaitingTeam());
    await untilShown("table");
    expect({
      count: countShown(),
      rows: rowsShown(),
      heads: headsRead(),
      list: listRead(),
      filter: filterRead(),
    }).toStrictEqual({
      count: 7,
      rows: 7,
      heads: ["Team", "State", "Pieces of work", "Tools", "Still open"],
      list: [
        "# Front office 3",
        "Customer service | Known | 1 | 3 | 1 1 question still open",
        "Mortgage advice | Known | 1 | 1 | None yet",
        "Client onboarding | Known | 1 | None yet | None yet",
        "# Back office 3",
        "Finance | Known | 2 | 4 | None yet",
        "Compliance | Known | 1 | None yet | 1 1 question still open",
        "Legal | Still waiting | None yet | None yet | None yet",
        "# Other teams 1",
        "Revenue | Known | None yet | None yet | None yet",
      ],
      filter: [
        "*All 7",
        "Known 6",
        "Still waiting 1",
        "With a question still open 2",
      ],
    });
  });

  it("shows each piece of work under its team, with its state, how far its workflow is, and its own questions still open", async () => {
    await listOn("/brain/sections/workflows", testWorkspace());
    await untilShown("table");
    expect({
      count: countShown(),
      rows: rowsShown(),
      heads: headsRead(),
      list: listRead(),
    }).toStrictEqual({
      count: 6,
      rows: 6,
      heads: ["Piece of work", "State", "In Workflows", "Still open"],
      list: [
        "# Customer service 1",
        "Email triage | Known | Drawn | 1 1 question still open",
        "# Mortgage advice 1",
        "Handing a signed mortgage file from advice to client onboarding without retyping it | Known | Not drawn yet | None yet",
        "# Client onboarding 1",
        "Client onboarding checks | Known | Running | None yet",
        "# Finance 2",
        "Supplier invoice approval | Known | Not drawn yet | None yet",
        "Weekly management report | Known | Not drawn yet | None yet",
        "# Compliance 1",
        "Complaint registration | Known | Not drawn yet | None yet",
      ],
    });
  });

  it("counts a question about a piece of work no team is named for on that piece of work's own row", async () => {
    await listOn("/brain/sections/workflows", withWorkOfNoTeam());
    await untilShown("table");
    const all = listRead().slice(-2);
    await choose("With a question still open");
    expect({ all, open: listRead() }).toStrictEqual({
      all: [
        "# No team yet 1",
        "Archiving closed files | Known | Not drawn yet | 1 1 question still open",
      ],
      open: [
        "# Customer service 1",
        "Email triage | Known | Drawn | 1 1 question still open",
        "# No team yet 1",
        "Archiving closed files | Known | Not drawn yet | 1 1 question still open",
      ],
    });
  });

  it("shows whether Grasp can reach each tool, with the way to the connectors for an admin, and marks the tool a question still open names", async () => {
    await listOn("/brain/sections/tools", withToolQuestion());
    await untilShown("table");
    const admin = {
      count: countShown(),
      rows: rowsShown(),
      heads: headsRead(),
      list: listRead(),
      filter: filterRead(),
      manage: [...document.querySelectorAll("table a[href='/connectors']")].map(
        (link) => link.getAttribute("aria-label")
      ),
    };
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await listOn("/brain/sections/tools", withToolQuestion(), "user");
    await untilShown("table");
    expect({
      admin,
      member: {
        links: document.querySelectorAll("table a[href='/connectors']").length,
        manage: document
          .querySelector("table")
          ?.textContent?.includes("Manage"),
      },
    }).toStrictEqual({
      admin: {
        count: 7,
        rows: 7,
        heads: ["Tool", "Named by", "Grasp access", "Still open"],
        list: [
          "Outlook | 1 team | Connected · Manage | None yet",
          "CRM | 2 teams | Can be connected · Manage | 1 1 question still open",
          "Microsoft Copilot | 1 team | No connector yet | None yet",
          "Mortgage portal | 1 team | No connector yet | None yet",
          "Excel | 1 team | Connected · Manage | None yet",
          "Word | 1 team | Connected · Manage | None yet",
          "Exact Online | 1 team | No connector yet | None yet",
        ],
        filter: [
          "*All 7",
          "Grasp can reach it 3",
          "Named in a question still open 1",
        ],
        manage: [
          "Manage the connection to Outlook",
          "Manage the connection to CRM",
          "Manage the connection to Excel",
          "Manage the connection to Word",
        ],
      },
      member: { links: 0, manage: false },
    });
  });

  it("groups the questions still open under who can answer them, then the answered, and says where the board's own are", async () => {
    await listOn("/brain/sections/gaps", withToolQuestion());
    await untilShown("table");
    expect({
      count: countShown(),
      rows: rowsShown(),
      heads: headsRead(),
      list: listRead(),
      filter: filterRead(),
      board: document.querySelector("a[href='/brain/vision']")?.closest("p")
        ?.textContent,
    }).toStrictEqual({
      count: 6,
      rows: 6,
      heads: ["Question", "Step", "Since"],
      list: [
        "# CFO can answer 1",
        "What is the monthly budget for AI?About Vision page | Still open | Aug 25, 2026",
        "# Head of compliance can answer 1",
        "How many complaints come in each month?About Compliance and Complaint registration | Still open | Aug 29, 2026",
        "# Team lead mortgage advice can answer 1",
        "Who answers a forwarded question?About Email triage and Customer service | Still open | Aug 26, 2026",
        "# Head of IT can answer 2",
        "Who allowed ChatGPT? | Still open | Aug 22, 2026",
        "May the CRM hold customers' complaints?About CRM | Still open | Aug 26, 2026",
        "# Answered 1",
        "Above what amount does the CFO approve an invoice?About Supplier invoice approval, Email triage, and Customer service | Answered | Sep 15, 2026",
      ],
      filter: ["*All 6", "Still open 5", "Answered 1"],
      board: "One more question, for the board, is on the Vision page.",
    });
  });

  it("dates a question a member reads by when it was noticed, where its source is a pool begun weeks before", async () => {
    // Core gives a member a question from a pool of conversations dated by
    // its own conversation's week (apps/core/src/brain/conversations.ts).
    const ws = asMember();
    await listOn(
      "/brain/sections/gaps",
      {
        ...ws,
        gaps: [
          ...ws.gaps,
          {
            id: "gap-pooled",
            question: "Who signs a late refund?",
            owner: "Head of IT",
            sourceId: "src-service",
            date: "2026-11-09",
            about: ["tool-crm"],
          },
        ],
      },
      "user"
    );
    await untilShown("table");
    expect(
      listRead().filter((row) => row.startsWith("Who signs a late refund?"))
    ).toStrictEqual([
      "Who signs a late refund?About CRM | Still open | Nov 9, 2026",
    ]);
  });

  it("counts the sources it shows as rows, never a group's own page, whose heading leads to it", async () => {
    await listOn("/brain/sections/sources", testWorkspace());
    await untilShown("table");
    const headings = [
      ...document.querySelectorAll<HTMLAnchorElement>(
        "table tbody tr:not(:has(a[data-row-target])) a"
      ),
    ].map((link) => `${link.textContent} ${link.getAttribute("href") ?? ""}`);
    expect({
      count: countShown(),
      rows: rowsShown(),
      heads: headsRead(),
      groups: listRead().filter((line) => line.startsWith("#")),
      first: listRead().slice(0, 3),
      headings,
      filter: filterRead(),
    }).toStrictEqual({
      count: 39,
      rows: 39,
      heads: ["Source", "How it came", "Who", "Date", "Statements"],
      groups: [
        "# With the board 1",
        "# Stakeholder interviews 6",
        "# Employee interviews 23",
        "# Chats with Grasp 1",
        "# Pulse 1",
        "# Documents 4",
        "# Connections 3",
      ],
      // The board's check-in of step 5 names no interviewee: a team's
      // interview outside step 1, never guessed the board's.
      first: [
        "# With the board 1",
        "Vision conversation with the board | Said | CEO, COO and CFO | Aug 25, 2026 | None yet",
        "# Stakeholder interviews 6",
      ],
      headings: [
        "Pulse /brain/sources-pulse",
        "Documents /brain/sources-documents",
        "Connections /brain/sources-connections",
      ],
      filter: ["*All 39", "Said 31", "Written 7", "Seen 1"],
    });
  });

  it("leaves out the column of who gave a source when no source says who", async () => {
    const ws = testWorkspace();
    await listOn("/brain/sections/sources", {
      ...ws,
      sources: ws.sources.map(({ who: _who, ...source }) => source),
    });
    await untilShown("table");
    expect(headsRead()).toStrictEqual([
      "Source",
      "How it came",
      "Date",
      "Statements",
    ]);
  });

  it("keeps the filter in the address, through a reload and back from a row's page", async () => {
    const router = await listOn("/brain/sections/teams", withWaitingTeam());
    await untilShown("table");
    await choose("Still waiting");
    const chosen = {
      search: { ...router.state.location.search },
      list: listRead(),
      count: countShown(),
    };
    // Into the row's page, then back.
    await act(async () => {
      document.querySelector<HTMLAnchorElement>("a[data-row-target]")?.click();
      await Promise.resolve();
    });
    await untilShown("[data-note-page]");
    const opened = document.querySelector("[data-note-page]")?.textContent;
    await act(async () => {
      router.history.back();
      await Promise.resolve();
    });
    await untilShown("table");
    const back = {
      search: { ...router.state.location.search },
      list: listRead(),
    };
    // The same address, opened again.
    const { href } = router.state.location;
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await listOn(href, withWaitingTeam());
    await untilShown("table");
    expect({
      chosen,
      opened,
      back,
      reloaded: { list: listRead(), filter: filterRead() },
    }).toStrictEqual({
      chosen: {
        search: { show: "waiting" },
        list: [
          "# Back office 1",
          "Legal | Still waiting | None yet | None yet | None yet",
        ],
        count: 1,
      },
      opened: "team-legal",
      back: {
        search: { show: "waiting" },
        list: [
          "# Back office 1",
          "Legal | Still waiting | None yet | None yet | None yet",
        ],
      },
      reloaded: {
        list: [
          "# Back office 1",
          "Legal | Still waiting | None yet | None yet | None yet",
        ],
        filter: [
          "All 7",
          "Known 6",
          "*Still waiting 1",
          "With a question still open 2",
        ],
      },
    });
  });

  it("holds and finds what is typed while the address follows, a letter erased meanwhile staying erased", async () => {
    const router = await listOn("/brain/sections/sources", testWorkspace());
    await untilShown("table");
    await type("see");
    // The router, slow: each search waits until it is let go.
    const waiting: (() => Promise<void>)[] = [];
    const go = router.navigate;
    vi.spyOn(router, "navigate").mockImplementation(async (options) => {
      const there = Promise.withResolvers<null>();
      waiting.push(async () => {
        await go(options);
        there.resolve(null);
      });
      await there.promise;
    });
    await type("seen");
    const ahead = { typed: searched(), count: countShown() };
    await type("see");
    const typed: (string | undefined)[] = [];
    for (const follow of waiting) {
      // oxlint-disable-next-line no-await-in-loop -- one address after another
      await act(follow);
      typed.push(searched());
    }

    expect({ ahead, typed }).toStrictEqual({
      ahead: { typed: "seen", count: 1 },
      typed: ["see", "see"],
    });
  });

  it("keeps a filter pressed while the address follows when a search is typed after it", async () => {
    const router = await listOn("/brain/sections/sources", testWorkspace());
    await untilShown("table");
    // The router, slow: nothing has reached the address yet.
    const go = router.navigate;
    const waiting: (() => Promise<void>)[] = [];
    vi.spyOn(router, "navigate").mockImplementation(async (options) => {
      const there = Promise.withResolvers<null>();
      waiting.push(async () => {
        await go(options);
        there.resolve(null);
      });
      await there.promise;
    });
    await choose("Said");
    await type("board");
    for (const follow of waiting) {
      // oxlint-disable-next-line no-await-in-loop -- one address after another
      await act(follow);
    }

    expect({ ...router.state.location.search }).toStrictEqual({
      show: "said",
      q: "board",
    });
  });

  it("follows a link to the same list without its search", async () => {
    const router = await listOn("/brain/sections/sources", testWorkspace());
    await untilShown("table");
    await type("SEEN");
    await act(async () => {
      router.history.push("/brain/sections/sources");
      await router.load();
    });

    expect({
      typed: searched(),
      rows: rowsShown(),
    }).toStrictEqual({ typed: "", rows: 39 });
  });

  it("finds rows by the words they show, keeps the search in the address, and says so when nothing matches", async () => {
    const router = await listOn("/brain/sections/sources", testWorkspace());
    await untilShown("table");
    // "seen" is the Pulse row's How it came, and nothing else's words.
    await type("SEEN");
    const found = {
      search: { ...router.state.location.search },
      list: listRead(),
      count: countShown(),
    };
    await type("zzz");
    const none = {
      search: { ...router.state.location.search },
      said: document.body.textContent.includes("Nothing in this list matches."),
      table: document.querySelector("table") === null,
      count: countShown(),
    };
    const every = [...document.querySelectorAll("button")].find(
      (button) => button.textContent === "Show every row"
    );
    await act(async () => {
      every?.click();
      await Promise.resolve();
    });
    await untilShown("table");
    expect({
      found,
      none,
      cleared: {
        search: { ...router.state.location.search },
        rows: rowsShown(),
      },
    }).toStrictEqual({
      found: {
        search: { q: "SEEN" },
        list: [
          "# Pulse 1",
          "Pulse on company laptops | Seen | IT admin | Aug 22, 2026 | None yet",
        ],
        count: 1,
      },
      none: { search: { q: "zzz" }, said: true, table: true, count: 0 },
      cleared: { search: {}, rows: 39 },
    });
  });

  it("finds rows by the heading they stand under", async () => {
    await listOn("/brain/sections/workflows", testWorkspace());
    await untilShown("table");
    await type("finance");
    const work = listRead();
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await listOn("/brain/sections/gaps", withToolQuestion());
    await untilShown("table");
    await type("head of it");
    expect({ work, questions: listRead() }).toStrictEqual({
      work: [
        "# Finance 2",
        "Supplier invoice approval | Known | Not drawn yet | None yet",
        "Weekly management report | Known | Not drawn yet | None yet",
      ],
      questions: [
        "# Head of IT can answer 2",
        "Who allowed ChatGPT? | Still open | Aug 22, 2026",
        "May the CRM hold customers' complaints?About CRM | Still open | Aug 26, 2026",
      ],
    });
  });

  it("filters and searches at once, shows every row for a choice the list hasn't got, and adds no step to the history", async () => {
    const router = await listOn(
      "/brain/sections/teams?show=nonsense",
      withWaitingTeam()
    );
    await untilShown("table");
    const unknown = { filter: filterRead(), rows: rowsShown() };
    const steps = router.history.length;
    await choose("Known");
    await type("b");
    await type("back");
    await type("back office");
    expect({
      unknown,
      search: { ...router.state.location.search },
      list: listRead(),
      count: countShown(),
      added: router.history.length - steps,
    }).toStrictEqual({
      unknown: {
        filter: [
          "*All 7",
          "Known 6",
          "Still waiting 1",
          "With a question still open 2",
        ],
        rows: 7,
      },
      search: { show: "known", q: "back office" },
      list: [
        "# Back office 2",
        "Finance | Known | 2 | 4 | None yet",
        "Compliance | Known | 1 | None yet | 1 1 question still open",
      ],
      count: 2,
      added: 0,
    });
  });

  it("shows a member only what core sends a member: no column about a team's lead, size or invitation, and no way to the connectors", async () => {
    await listOn("/brain/sections/teams", asMember(), "user");
    await untilShown("table");
    const teams = { heads: headsRead(), list: listRead() };
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await listOn("/brain/sections/workflows", asMember(), "user");
    await untilShown("table");
    const work = listRead().filter((line) => line.startsWith("Email triage"));
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    await listOn("/brain/sections/tools", asMember(), "user");
    await untilShown("table");
    const cells = [...document.querySelectorAll("table td")].map((cell) =>
      cell.textContent.trim()
    );
    expect({
      teams,
      work,
      tools: {
        heads: headsRead(),
        manage: document.querySelectorAll("a[href='/connectors']").length,
        // Nothing said as a bare no or nought about what a member isn't sent.
        bare: cells.filter((cell) => ["0", "No", "None"].includes(cell)),
      },
    }).toStrictEqual({
      teams: {
        heads: ["Team", "State", "Pieces of work", "Tools", "Still open"],
        list: [
          "# Front office 3",
          "Customer service | Known | 1 | 3 | 1 1 question still open",
          "Mortgage advice | Known | 1 | 1 | None yet",
          "Client onboarding | Known | 1 | None yet | None yet",
          "# Other teams 3",
          "Finance | Known | 2 | 4 | None yet",
          "Compliance | Known | 1 | None yet | 1 1 question still open",
          "Revenue | Known | None yet | None yet | None yet",
        ],
      },
      // Its workflow isn't shared with the reader: not drawn, as its own page says, never a blank.
      work: ["Email triage | Known | Not drawn yet | 1 1 question still open"],
      tools: {
        heads: ["Tool", "Named by", "Grasp access", "Still open"],
        manage: 0,
        bare: [],
      },
    });
  });

  it("speaks German to a German reader, its filter and columns included", async () => {
    i18n.loadAndActivate({ locale: "de", messages: german });
    await listOn("/brain/sections/teams", withWaitingTeam());
    await untilShown("table");
    expect({
      heads: headsRead(),
      filter: filterRead(),
      search: document
        .querySelector("input[type=search]")
        ?.getAttribute("aria-label"),
    }).toStrictEqual({
      heads: ["Team", "Zustand", "Tätigkeiten", "Tools", "Noch offen"],
      filter: ["*Alle 7", "Bekannt 6", "Wartet noch 1", "Mit offener Frage 2"],
      search: "Diese Liste durchsuchen",
    });
  });
});
