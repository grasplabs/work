// @vitest-environment happy-dom
import type { Workspace } from "@grasp-os/shared/brain";
import { act } from "react";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { untilShown } from "../test-dom.ts";
import { brainOn, coreWithThinking, unmountBrain } from "./test-brain-page.tsx";
import { testWorkspace } from "./test-workspace.ts";

// The Brain's own page. Seen whole: the brain as a still drawing, a mark
// for each note and a diamond for each question still open, each region
// named beside it; and the list beside it, as a person reads and uses it
// without a pointer: a row per region the company fills and one for the
// tools, each counted, each a link in the page's order that goes into it;
// the arrow keys, the pointer on the drawing and the rows lighting the same
// region. Inside a region: the brain a small plate, the chosen note's
// preview under it, the region's teams as headings and their work as links.
// And the list of tools the tools' row leads to, which marks the tools a
// question still open names.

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

/** The list's rows as read: each cell's words. */
const rowsRead = (): string[][] =>
  [
    ...document.querySelectorAll<HTMLTableRowElement>(
      'table[aria-label="The brain\'s regions, counted"] tbody tr'
    ),
  ].map((row) =>
    [...row.cells].map((cell) => cell.textContent.replaceAll(/\s+/gu, " "))
  );

/** The way into each row, in the order the keys reach them: links, none taken out of the order. */
const rowLinks = (): HTMLAnchorElement[] =>
  [
    ...document.querySelectorAll<HTMLAnchorElement>("a[data-row-target]"),
  ].filter((link) => link.tabIndex >= 0);

/** The rows lit with a region on the brain, by name. */
const litRows = (): string[] =>
  [
    ...document.querySelectorAll<HTMLTableRowElement>(
      'tbody tr[data-state="selected"]'
    ),
  ].map((row) => row.querySelector("a")?.textContent ?? "");

/** A key pressed where focus is unless named, with what is held: whether the page left it to the browser. */
const press = (
  key: string,
  on: Element = document.activeElement ?? document.body,
  held: KeyboardEventInit = {}
): boolean => {
  let kept = true;
  act(() => {
    kept = on.dispatchEvent(
      new KeyboardEvent("keydown", {
        key,
        bubbles: true,
        cancelable: true,
        ...held,
      })
    );
  });
  return kept;
};

/** The Brain page itself, which takes its keys. */
const brainPage = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('section[aria-label="The brain"]');

/** A listener that takes the key itself, as a widget does. */
const handled = (event: Event) => {
  event.preventDefault();
};

/** A region's name beside the drawing: a way in for the pointer, which the keys reach by the list instead. */
const nameOnMap = (name: string): HTMLAnchorElement => {
  const found = [
    ...document.querySelectorAll<HTMLAnchorElement>(
      "[data-brain-map] div[aria-hidden] > a"
    ),
  ].find((link) => link.textContent === name);
  if (found === undefined) {
    throw new Error(`No name ${name} on the brain`);
  }
  return found;
};

/** The regions' names on the drawing that stand lifted. */
const liftedOnMap = (): string[] =>
  [...document.querySelectorAll("[data-brain-map] a[data-lifted]")].map(
    (link) => link.textContent
  );

/** What the drawing and the list light, by name. */
const litNow = () => ({ map: liftedOnMap(), list: litRows() });

/** The pointer coming onto a region's name on the drawing, or leaving it. */
const pointAt = (name: string, event = "pointerover") => {
  act(() => {
    nameOnMap(name).dispatchEvent(new PointerEvent(event, { bubbles: true }));
  });
};

/** A plain click on `element`, as the pointer makes it. */
const clickOn = async (element: Element | null | undefined) => {
  await act(async () => {
    element?.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })
    );
    await Promise.resolve();
  });
};

/** The keys' focus coming onto `element`, as Tab brings it. */
const focusOn = (element: HTMLElement | undefined) => {
  act(() => {
    element?.focus();
  });
};

/** A row's link in the list, by name. */
const rowLink = (name: string): HTMLAnchorElement | undefined =>
  rowLinks().find((link) => link.textContent === name);

/** Enter where focus is: what the page goes into. On a link it is the browser's, which follows it as a click does. */
const enterGoes = async (
  router: Awaited<ReturnType<typeof brainOn>>
): Promise<string> => {
  const at = document.activeElement;
  const kept = press("Enter");
  await act(async () => {
    await Promise.resolve();
  });
  if (at instanceof HTMLAnchorElement) {
    // On a link Enter is the browser's: the page leaves it, and the browser follows the link.
    if (!kept) {
      return "taken from the link by the page";
    }
    await clickOn(at);
  }
  return `${router.state.location.pathname} ${String(router.state.location.search.region)}`;
};

/** How many questions the page says are still open in all, over its list. */
const totalSaid = (): number =>
  Number(
    /(?<count>\d+) questions? (?:is|are) still open/u.exec(
      document.querySelector("table")?.closest("section")?.firstElementChild
        ?.textContent ?? ""
    )?.groups?.count ?? Number.NaN
  );

/** The sidebar's parts of the brain: each one's name, the count at its end, and whether it is the page open. */
const sidebarParts = () =>
  [
    ...document.querySelectorAll('[role=tree] [role=treeitem][aria-level="1"]'),
  ].map((item) => {
    const link = item.querySelector(":scope > [data-slot=tree-label] a");
    const count = [
      ...(link?.querySelectorAll('span[aria-hidden="true"]') ?? []),
    ].find((span) => /^\d+$/u.test(span.textContent));
    return {
      name: link?.querySelector(":scope > span:not([aria-hidden])")
        ?.textContent,
      open: Number(count?.textContent ?? 0),
      current: item.hasAttribute("aria-current"),
    };
  });

describe("the list beside the brain", () => {
  afterEach(() => {
    unmountBrain();
  });

  it("counts each region by state and by its questions still open, sources and tools by their questions alone", async () => {
    await brainOn("/brain", withToolQuestion());
    await untilShown("table");
    expect({
      // Over the table: the company's name, and how many questions are still open in all.
      said: document.querySelector("table")?.closest("section")
        ?.firstElementChild?.textContent,
      rows: rowsRead(),
    }).toStrictEqual({
      // Each question once: on the board the one asked about the budget and the board's own, which
      // has no answer; one about a team's work in front and one in the back; the one about nothing
      // the brain holds with what came in; and the one about a tool.
      said: "Example Bank6 questions are still open.",
      rows: [
        ["BoardPlans and goals", "4", "0", "2 2 questions still open"],
        [
          "Front officeCustomer service, Mortgage advice, and Client onboarding",
          "6",
          "0",
          "1 1 question still open",
        ],
        [
          "Back officeFinance and Compliance",
          "5",
          "0",
          "1 1 question still open",
        ],
        ["Other teamsRevenue", "1", "0", "0"],
        [
          "What came inWhat was heard, written and connected",
          "Sources have no state",
          "1 1 question still open",
        ],
        [
          "ToolsNamed by the teams, in no region",
          "Tools have no state",
          "1 1 question still open",
        ],
      ],
    });
  });

  it("reaches every region and the tools by the keys, in order, each a link named for a screen reader", async () => {
    await brainOn("/brain", withToolQuestion());
    await untilShown("table");
    const links = rowLinks();
    expect({
      names: links.map((link) => link.textContent),
      to: links.map((link) => link.getAttribute("href")),
      heads: [...document.querySelectorAll("thead th")]
        .map((head) => head.textContent)
        .slice(1),
    }).toStrictEqual({
      names: [
        "Board",
        "Front office",
        "Back office",
        "Other teams",
        "What came in",
        "Tools",
      ],
      to: [
        "/brain?region=frontal",
        "/brain?region=parietal",
        "/brain?region=occipital",
        "/brain?region=cerebellum",
        "/brain?region=stem",
        "/brain/sections/tools",
      ],
      heads: ["Known", "Still waiting", "Still open"],
    });
  });

  it("steps through the regions with the arrow keys on the page, from row to row on the list, and goes into the region a row names", async () => {
    const router = await brainOn("/brain", withToolQuestion());
    await untilShown("table");
    // Arrived on the page, focus is on it: the arrows work at once, no click first.
    const arrived = document.activeElement === brainPage();
    // From none lit, back is the last row, and on round to the first: focus goes to it, which
    // lights it and names it.
    press("ArrowLeft");
    const last = { lit: litRows(), focus: document.activeElement?.textContent };
    press("ArrowRight");
    press("ArrowRight");
    const stepped = litRows();
    const back = rowLinks().find((link) => link.textContent === "Back office");
    act(() => {
      back?.focus();
    });
    // The row focused lights its region on the brain, and in the list; the keys' choice is let go.
    const focused = litRows();
    // On a row the arrows go from row to row, focus lighting each.
    const onRow = back === undefined ? false : press("ArrowRight", back);
    const nextRow = litRows();
    press("ArrowLeft");
    act(() => {
      brainPage()?.focus();
    });
    // An arrow something in the page already took is not the page's.
    brainPage()?.addEventListener("keydown", handled, { once: true });
    press("ArrowRight");
    const afterHandled = litRows();
    await act(async () => {
      back?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })
      );
      await Promise.resolve();
    });
    expect({
      arrived,
      last,
      stepped,
      focused,
      onRow,
      nextRow,
      afterHandled,
      at: router.state.location.pathname,
      region: router.state.location.search.region,
    }).toStrictEqual({
      arrived: true,
      last: { lit: ["Tools"], focus: "Tools" },
      stepped: ["Front office"],
      focused: ["Back office"],
      onRow: false,
      nextRow: ["Other teams"],
      afterHandled: [],
      at: "/brain",
      region: "occipital",
    });
  });

  it("goes into a region by its name beside the drawing, its name taking focus, and back out to its row in the list", async () => {
    const router = await brainOn("/brain", withToolQuestion());
    await untilShown("table");
    pointAt("Back office");
    const pointed = litNow();
    await clickOn(nameOnMap("Back office"));
    await untilShown("h1");
    const inside = {
      region: router.state.location.search.region,
      focus: document.activeElement?.tagName,
    };
    // Out again by the keys: focus on the region's row, lit by it, the way back in.
    press("Escape", document.activeElement ?? document.body);
    await untilShown("table");
    expect({
      pointed,
      inside,
      out: litNow(),
      focus: document.activeElement?.textContent,
    }).toStrictEqual({
      pointed: { map: ["Back office"], list: ["Back office"] },
      inside: { region: "occipital", focus: "H1" },
      out: { map: ["Back office"], list: ["Back office"] },
      focus: "Back office",
    });
  });

  it("lets go of a region the pointer leaves, and goes into it by its outline on the drawing", async () => {
    const router = await brainOn("/brain", withToolQuestion());
    await untilShown("table");
    pointAt("Other teams");
    const pointed = litNow();
    pointAt("Other teams", "pointerout");
    const left = litNow();
    await clickOn(
      document.querySelector(
        '[data-brain-map] svg a:has(> [data-region="parietal"])'
      )
    );
    expect({
      pointed,
      left,
      region: router.state.location.search.region,
    }).toStrictEqual({
      pointed: { map: ["Other teams"], list: ["Other teams"] },
      left: { map: [], list: [] },
      region: "parietal",
    });
  });

  it("lights the keys' choice on the brain and in the list once they come after the pointer, and goes into it", async () => {
    const router = await brainOn("/brain", withToolQuestion());
    await untilShown("table");
    pointAt("Back office");
    const pointed = litNow();
    // The pointer rests where it is; the keys came last.
    press("ArrowRight");
    const stepped = litNow();
    expect({ pointed, stepped, goes: await enterGoes(router) }).toStrictEqual({
      pointed: { map: ["Back office"], list: ["Back office"] },
      stepped: { map: ["Other teams"], list: ["Other teams"] },
      goes: "/brain cerebellum",
    });
  });

  it("lights the row the focus comes to, over the region the pointer rests on, with or without the keys before", async () => {
    const router = await brainOn("/brain", withToolQuestion());
    await untilShown("table");
    pointAt("Front office");
    focusOn(rowLink("Board"));
    const tabbed = litNow();
    // Letting go of the row lets go of what it lit: the pointer's region came before it.
    act(() => {
      rowLink("Board")?.blur();
    });
    const left = litNow();
    // The keys from the page itself: with none lit they go to the first row, which lights it.
    act(() => {
      brainPage()?.focus();
    });
    press("ArrowRight");
    const keyed = {
      lit: litNow(),
      focus: document.activeElement?.textContent,
    };
    focusOn(rowLink("Back office"));
    const tabbedAfterKeys = litNow();
    expect({
      tabbed,
      left,
      keyed,
      tabbedAfterKeys,
      goes: await enterGoes(router),
    }).toStrictEqual({
      tabbed: { map: ["Board"], list: ["Board"] },
      left: { map: [], list: [] },
      keyed: { lit: { map: ["Board"], list: ["Board"] }, focus: "Board" },
      tabbedAfterKeys: { map: ["Back office"], list: ["Back office"] },
      goes: "/brain occipital",
    });
  });

  it("goes into the region the pointer lit by Enter on the page itself, and nowhere with none lit", async () => {
    const router = await brainOn("/brain", withToolQuestion());
    await untilShown("table");
    const arrived = document.activeElement === brainPage();
    const noneLit = await enterGoes(router);
    pointAt("Back office");
    expect({
      arrived,
      noneLit,
      pointerLit: await enterGoes(router),
    }).toStrictEqual({
      arrived: true,
      noneLit: "/brain undefined",
      pointerLit: "/brain occipital",
    });
  });

  it("lights no region on the brain while the tools' row has the focus, whatever the pointer rests on, and goes to the tools", async () => {
    const router = await brainOn("/brain", withToolQuestion());
    await untilShown("table");
    pointAt("Front office");
    focusOn(rowLink("Tools"));
    expect({ lit: litNow(), goes: await enterGoes(router) }).toStrictEqual({
      lit: { map: [], list: ["Tools"] },
      goes: "/brain/sections/tools undefined",
    });
  });

  it("leaves the arrows alone while Grasp's thinking is shown over the brain", async () => {
    await brainOn(
      "/brain?think=chat-1:1",
      withToolQuestion(),
      coreWithThinking()
    );
    await untilShown("table");
    // Grasp's thinking, drawn over the brain once its chat is read: its dive, fetched then, shows.
    await untilShown('[data-shown="true"]:has(> canvas)');
    // The page's own work for it done, as before a key the person presses: its keys follow the thought.
    await act(async () => {
      await Promise.resolve();
    });
    expect({ kept: press("ArrowRight"), lit: litRows() }).toStrictEqual({
      kept: true,
      lit: [],
    });
  });

  it("counts in the sidebar what the page counts, each part once, and marks the tools' row on the list of tools", async () => {
    const router = await brainOn("/brain", withToolQuestion());
    await untilShown("table");
    await untilShown("[role=tree]");
    const whole = sidebarParts();
    const total = totalSaid();
    await act(async () => {
      await router.navigate({
        to: "/brain/sections/$sectionId",
        params: { sectionId: "tools" },
      });
    });
    expect({
      parts: whole.map(({ name, open }) => [name, open]),
      sum: whole.reduce((sum, part) => sum + part.open, 0),
      current: sidebarParts()
        .filter((part) => part.current)
        .map((part) => part.name),
    }).toStrictEqual({
      parts: [
        ["Board", 2],
        ["Front office", 1],
        ["Back office", 1],
        ["Other teams", 0],
        ["What came in", 1],
        ["Tools", 1],
      ],
      sum: total,
      current: ["Tools"],
    });
  });

  it("leads from the tools' row to the list of tools, which marks the tool a question still open names", async () => {
    await brainOn("/brain/sections/tools", withToolQuestion());
    // Each tool's row, by its name.
    const marked = [
      ...document.querySelectorAll<HTMLTableRowElement>("table tbody tr"),
    ]
      .filter((row) => row.textContent.includes("question still open"))
      .map((row) => row.querySelector("a[data-row-target]")?.textContent);
    expect(marked).toStrictEqual(["CRM"]);
  });

  it("has no row for the tools while the teams named none", async () => {
    const ws = testWorkspace();
    await brainOn("/brain", {
      ...ws,
      tools: [],
      statements: ws.statements.map((statement) => ({
        ...statement,
        toolIds: [],
      })),
    });
    await untilShown("table");
    expect(rowLinks().map((link) => link.textContent)).toStrictEqual([
      "Board",
      "Front office",
      "Back office",
      "Other teams",
      "What came in",
    ]);
  });
});

/** The test company with a team nobody in it has been heard yet, in the front office. */
const withUnheardTeam = (): Workspace => {
  const ws = testWorkspace();
  return {
    ...ws,
    teams: [
      ...ws.teams,
      {
        id: "team-legal",
        name: "Legal",
        sourceId: "src-directory",
        counts: [{ sourceId: "src-directory", date: "2026-08-20", people: 4 }],
        stakeholders: [],
      },
    ],
    teamGroups: ws.teamGroups.map((group, at) =>
      at === 0 ? { ...group, teamIds: [...group.teamIds, "team-legal"] } : group
    ),
  };
};

/** The test company before anyone in a team was heard: its teams on the staff list, what its board said, and nothing more. */
const nobodyHeard = (): Workspace => {
  const ws = testWorkspace();
  const sources = ws.sources.filter(
    (source) =>
      !(source.kind === "interview" && source.interviewee !== undefined)
  );
  const kept = new Set(sources.map((source) => source.id));
  return {
    ...ws,
    sources,
    statements: ws.statements.filter((statement) =>
      kept.has(statement.sourceId)
    ),
    gaps: ws.gaps.filter((gap) => kept.has(gap.sourceId)),
    workflows: [],
  };
};

/** How many marks the drawing makes in one look: each mark one shape, begun with a move. */
const inked = (look: string): number =>
  (
    document
      .querySelector(`[data-brain-map] path[data-ink="${look}"]`)
      ?.getAttribute("d") ?? ""
  ).split("M").length - 1;

/** The page's breadcrumb, as read. */
const crumbsRead = (): string[] =>
  [
    ...document.querySelectorAll(
      'nav[aria-label="Breadcrumb"] li:not([role="presentation"])'
    ),
  ].map((item) => item.textContent.trim());

/** The region's own column, under its name. */
const regionColumn = (): Element | null | undefined =>
  document.querySelector("h1")?.parentElement?.parentElement;

/** The headings in `within`, each as its level and words. */
const headingsRead = (within: Element | null | undefined): string[] =>
  [...(within?.querySelectorAll("h1, h2, h3") ?? [])].map(
    (heading) => `${heading.tagName} ${heading.textContent}`
  );

/** The note chosen, as its preview under the plate says it: its title, or what it asks for while none is. */
const previewRead = (): string | undefined =>
  document.querySelector('section[aria-label="The note chosen"] h2')
    ?.textContent ??
  (document.body.textContent.includes(
    "Choose anything in this region to see it here."
  )
    ? "none chosen"
    : undefined);

/** What the preview says the note chosen is, and of which team: its first line. */
const previewKind = (): string | undefined =>
  document.querySelector('section[aria-label="The note chosen"] p')
    ?.textContent ?? undefined;

/** What the preview says of the note chosen in a sentence. */
const previewSentence = (): string | undefined =>
  [...document.querySelectorAll('section[aria-label="The note chosen"] p')]
    .map((line) => line.textContent)
    .find((line) => line.endsWith("."));

/** Where focus is, as its element and its name: a tile's, its title. */
const focusRead = (): string => {
  const at = document.activeElement;
  return `${at?.tagName ?? ""} ${at?.querySelector("h3")?.textContent ?? at?.textContent ?? ""}`;
};

/** What the preview says to a screen reader as the note chosen changes. */
const saidRead = (): string | undefined =>
  document.querySelector('[data-region-view] [aria-live="polite"]')
    ?.textContent;

/** A note's link in the region, a heading's or a tile's. */
const noteLink = (noteId: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("[data-note-link]")].find(
    (link) => link.dataset.noteLink === noteId
  );

/** The region's note links Tab reaches: one at a time. */
const noteLinksInTabOrder = (): (string | undefined)[] =>
  [...document.querySelectorAll<HTMLElement>("[data-note-link]")]
    .filter((link) => link.tabIndex >= 0)
    .map((link) => link.dataset.noteLink);

/** A key pressed where focus is, and what it set going done. */
const pressedHere = async (key: string) => {
  press(key, document.activeElement ?? document.body);
  await act(async () => {
    await Promise.resolve();
  });
};

describe("the drawing, and a region from inside", () => {
  afterEach(() => {
    unmountBrain();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it("draws a mark for each note, a diamond for each question still open, and names each region the company fills beside it, as one picture said in one sentence", async () => {
    await brainOn("/brain", withUnheardTeam());
    await untilShown("[data-brain-map]");
    const figure = document.querySelector("[data-brain-map]");
    expect({
      marks: {
        known: inked("known"),
        waiting: inked("waiting"),
        sources: inked("sources"),
        open: inked("open"),
      },
      names: [
        ...document.querySelectorAll("[data-brain-map] div[aria-hidden] > a"),
      ].map((name) => name.textContent),
      // The six regions drawn; the one the company does not fill, its outline alone, no way in.
      outlines: document.querySelectorAll("[data-brain-map] path[data-region]")
        .length,
      waysIn: [...document.querySelectorAll("[data-brain-map] svg a")].map(
        (way) => way.getAttribute("href")
      ),
      // For the keys and a screen reader, the list is the way in: the drawing takes no focus.
      focusable: [
        ...(figure?.querySelectorAll<HTMLElement>("a, button") ?? []),
      ].filter((each) => each.tabIndex >= 0).length,
      said: figure?.querySelector("figcaption")?.textContent,
    }).toStrictEqual({
      // Known: the board's four, the teams heard and their work; waiting: Legal; a tick for each source; a diamond for each question but the one about a tool alone.
      marks: { known: 16, waiting: 1, sources: 39, open: 5 },
      names: [
        "Board",
        "Front office",
        "Back office",
        "Other teams",
        "What came in",
      ],
      outlines: 6,
      waysIn: [
        "/brain?region=frontal",
        "/brain?region=parietal",
        "/brain?region=occipital",
        "/brain?region=cerebellum",
        "/brain?region=stem",
      ],
      focusable: 0,
      said: "A drawing of the brain's regions, one mark for each note in them. The list beside it counts them.",
    });
  });

  it("lays a region out beside a small plate: each team a heading, its work links, and a team nobody has heard in a band of its own with the one action that fills it", async () => {
    await brainOn("/brain?region=parietal", withUnheardTeam(), {}, "admin");
    await untilShown("h1");
    // The innermost section that says so: the page itself is a section too.
    const band = [...document.querySelectorAll("section")].findLast((section) =>
      section.textContent.includes("Nobody in this team")
    );
    const invite = [...document.querySelectorAll("a")].find(
      (link) => link.textContent === "Invite them to an interview"
    );
    expect({
      crumbs: crumbsRead(),
      headings: headingsRead(regionColumn()),
      band: band === undefined ? [] : headingsRead(band),
      invite: invite?.getAttribute("href"),
      tile: regionColumn()?.querySelector("li a")?.getAttribute("href"),
      preview: previewRead(),
    }).toStrictEqual({
      crumbs: ["Brain", "Front office"],
      headings: [
        "H1 Front office",
        "H2 Customer service",
        "H3 Email triage",
        "H2 Mortgage advice",
        "H3 Handing a signed mortgage file from advice to client onboarding without retyping it",
        "H2 Client onboarding",
        "H3 Client onboarding checks",
        "H2 Legal",
      ],
      // The band under the team nobody has heard: its heading, and no tiles of work.
      band: ["H2 Legal"],
      invite: "/settings/interviews",
      tile: "/brain?region=parietal&note=cand-email",
      preview: "none chosen",
    });
  });

  it("says who can fill a team nobody has heard, to someone who is not an admin", async () => {
    await brainOn("/brain?region=parietal", withUnheardTeam());
    await untilShown("h1");
    expect({
      said: document.body.textContent.includes(
        "An admin can invite them to an interview."
      ),
      invite: [...document.querySelectorAll("a")].some(
        (link) => link.textContent === "Invite them to an interview"
      ),
    }).toStrictEqual({ said: true, invite: false });
  });

  it("moves focus through the region's notes by the arrows, the note with focus the one chosen and shown under the plate, and steps out by Escape", async () => {
    const router = await brainOn("/brain?region=occipital", withToolQuestion());
    await untilShown("h1");
    const entries = router.history.length;
    const before = {
      focus: focusRead(),
      preview: previewRead(),
      inTabOrder: noteLinksInTabOrder(),
      // On the plate the region shown is drawn, not a way into itself.
      plateLink:
        document
          .querySelector('[data-brain-map] path[data-region="occipital"]')
          ?.closest("a") ?? null,
    };
    await pressedHere("ArrowRight");
    const first = {
      focus: focusRead(),
      note: router.state.location.search.note,
      preview: previewRead(),
      said: saidRead(),
      crumbs: crumbsRead(),
    };
    await pressedHere("ArrowRight");
    const second = {
      focus: focusRead(),
      note: router.state.location.search.note,
      kind: previewKind(),
      sentence: previewSentence(),
      inTabOrder: noteLinksInTabOrder(),
    };
    await pressedHere("ArrowLeft");
    const back = focusRead();
    await pressedHere("End");
    const end = focusRead();
    await pressedHere("Home");
    const home = focusRead();
    // A click on the preview's text, to scroll it, leaves focus on the page itself: there the
    // moving keys are the browser's, to scroll, and Enter opens nothing.
    act(() => {
      brainPage()?.focus();
    });
    const inPreview = {
      left: ["ArrowDown", "ArrowUp", "Home", "End", "Enter"].map((key) =>
        press(key)
      ),
      note: router.state.location.search.note,
      path: router.state.location.pathname,
    };
    await pressedHere("Escape");
    const outOfNote = {
      search: router.state.location.searchStr,
      focus: focusRead(),
      // Letting go of the note takes its place in the history, as choosing it did.
      entries: router.history.length - entries,
    };
    await pressedHere("Escape");
    await untilShown("table");
    expect({
      before,
      first,
      second,
      back,
      end,
      home,
      inPreview,
      outOfNote,
      // Out of the region the history has one step more: Back from the whole brain is the region.
      whole: {
        search: router.state.location.searchStr,
        entries: router.history.length - entries,
      },
      crumbs: crumbsRead(),
    }).toStrictEqual({
      // Coming in, focus is on the region's name; its first note is the one Tab reaches.
      before: {
        focus: "H1 Back office",
        preview: "none chosen",
        inTabOrder: ["team-finance"],
        plateLink: null,
      },
      first: {
        focus: "A Finance",
        note: "team-finance",
        preview: "Finance",
        said: "In the preview: Finance",
        crumbs: ["Brain", "Back office"],
      },
      second: {
        focus: "A Supplier invoice approval",
        note: "cand-invoices",
        // A piece of work says its team.
        kind: "Piece of work · Finance",
        // The teams that raised it, never in how many sources.
        sentence:
          "Time-consuming work that could be automated, raised by Finance.",
        inTabOrder: ["cand-invoices"],
      },
      back: "A Finance",
      end: "A Complaint registration",
      home: "A Finance",
      inPreview: {
        left: [true, true, true, true, true],
        note: "team-finance",
        path: "/brain",
      },
      outOfNote: {
        search: "?region=occipital",
        focus: "H1 Back office",
        entries: 0,
      },
      whole: { search: "", entries: 1 },
      crumbs: ["Brain"],
    });
  });

  it("leaves Escape and Enter to a dialog or the chat over the page, and to what in it took them already", async () => {
    const router = await brainOn(
      "/brain?region=occipital&note=cand-invoices",
      withToolQuestion()
    );
    await untilShown("[data-region-view] h1");
    // A dialog, as the frame opens one over the page and outside it, with focus in it.
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    const inDialog = document.createElement("button");
    dialog.append(inDialog);
    document.body.append(dialog);
    focusOn(inDialog);
    const dialogEscape = press("Escape", inDialog);
    const dialogEnter = press("Enter", inDialog);
    dialog.remove();
    // A widget in the page that takes Escape itself, as a menu does to close.
    const tile = noteLink("cand-invoices");
    tile?.addEventListener("keydown", handled, { once: true });
    focusOn(tile);
    press("Escape", tile ?? document.body);
    await act(async () => {
      await Promise.resolve();
    });
    expect({
      dialogEscape,
      dialogEnter,
      search: router.state.location.searchStr,
      path: router.state.location.pathname,
    }).toStrictEqual({
      dialogEscape: true,
      dialogEnter: true,
      search: "?region=occipital&note=cand-invoices",
      path: "/brain",
    });
  });

  it("takes no key pressed outside the page: with a dialog over it or the page inert, focus on neither", async () => {
    const router = await brainOn("/brain", withToolQuestion());
    await untilShown("table");
    // A dialog over the page, outside it, and focus left on nothing: a click on its backdrop.
    const dialog = document.createElement("div");
    dialog.setAttribute("role", "dialog");
    document.body.append(dialog);
    act(() => {
      brainPage()?.blur();
    });
    const overDialog = ["ArrowRight", "Enter", "Escape"].map((key) =>
      press(key, document.body)
    );
    const litOverDialog = litRows();
    dialog.remove();
    // Inside a region, with the page inert behind a modal: it can hold no focus.
    await act(async () => {
      await router.navigate({
        to: "/brain",
        search: { region: "occipital", note: "cand-invoices" },
      });
    });
    await untilShown("[data-region-view] h1");
    brainPage()?.parentElement?.setAttribute("inert", "");
    act(() => {
      const at = document.activeElement;
      if (at instanceof HTMLElement) {
        at.blur();
      }
    });
    const inert = ["ArrowRight", "Enter", "Escape"].map((key) =>
      press(key, document.body)
    );
    await act(async () => {
      await Promise.resolve();
    });
    brainPage()?.parentElement?.removeAttribute("inert");
    expect({
      overDialog,
      litOverDialog,
      inert,
      search: router.state.location.searchStr,
      path: router.state.location.pathname,
    }).toStrictEqual({
      overDialog: [true, true, true],
      litOverDialog: [],
      inert: [true, true, true],
      search: "?region=occipital&note=cand-invoices",
      path: "/brain",
    });
  });

  it("puts focus on the page when Grasp's thinking shows with focus nowhere, so Escape puts it away", async () => {
    const router = await brainOn(
      "/brain?region=parietal",
      withToolQuestion(),
      coreWithThinking()
    );
    await untilShown("[data-region-view] h1");
    // Focus on nothing, as on a page that comes back with a thought already shown.
    act(() => {
      if (document.activeElement instanceof HTMLElement) {
        document.activeElement.blur();
      }
    });
    await act(async () => {
      await router.navigate({
        to: "/brain",
        search: { region: "parietal", think: "chat-1:1" },
      });
    });
    await untilShown('[data-shown="true"]:has(> canvas)');
    const onPage = document.activeElement === brainPage();
    press("Escape");
    await act(async () => {
      await Promise.resolve();
    });
    expect({
      onPage,
      search: router.state.location.searchStr,
      onName:
        document.activeElement ===
        document.querySelector("[data-region-view] h1"),
    }).toStrictEqual({
      onPage: true,
      search: "?region=parietal",
      onName: true,
    });
  });

  it("takes Escape alone while Grasp's thinking shows over a region, the region under it out of reach, and gives focus back after", async () => {
    const router = await brainOn(
      "/brain?region=parietal",
      withToolQuestion(),
      coreWithThinking()
    );
    await untilShown("[data-region-view] h1");
    const name = document.querySelector("[data-region-view] h1");
    const onName = document.activeElement === name;
    const link = noteLink("cand-email");
    // A thought about this region starts: the dive covers it, the region goes inert, and focus
    // leaves it for the page.
    await act(async () => {
      await router.navigate({
        to: "/brain",
        search: { region: "parietal", think: "chat-1:1" },
      });
    });
    await untilShown('[data-shown="true"]:has(> canvas)');
    const covered = {
      inert:
        document.querySelector("[data-region-view]")?.closest("[inert]") !==
        null,
      focus: document.activeElement === brainPage(),
    };
    const kept = [
      press("Enter"),
      link === undefined ? false : press("Enter", link),
      press("ArrowDown"),
    ];
    await act(async () => {
      await Promise.resolve();
    });
    const during = router.state.location.searchStr;
    // Escape puts the thought away, and focus goes back to the region's name it left.
    press("Escape");
    await act(async () => {
      await Promise.resolve();
    });
    await untilShown('[data-shown="false"]:has(> canvas)');
    expect({
      onName,
      covered,
      kept,
      during,
      after: router.state.location.searchStr,
      inert:
        document.querySelector("[data-region-view]")?.closest("[inert]") ??
        null,
      back: document.activeElement === name,
    }).toStrictEqual({
      onName: true,
      covered: { inert: true, focus: true },
      kept: [true, true, true],
      during: "?region=parietal&think=chat-1%3A1",
      after: "?region=parietal",
      inert: null,
      back: true,
    });
  });

  it("takes no focus from where the person is when the page comes or Grasp's thinking is played", async () => {
    // The chat's bar, outside the page, typed in while the Brain loads.
    const bar = document.createElement("textarea");
    document.body.append(bar);
    focusOn(bar);
    const router = await brainOn(
      "/brain",
      withToolQuestion(),
      coreWithThinking()
    );
    await untilShown("table");
    const arrived = document.activeElement === bar;
    // In a region with focus in the chat's panel, "See it in the brain" plays the thinking.
    await act(async () => {
      await router.navigate({ to: "/brain", search: { region: "occipital" } });
    });
    await untilShown("[data-region-view] h1");
    const panel = document.createElement("button");
    document.body.append(panel);
    focusOn(panel);
    await act(async () => {
      await router.navigate({ to: "/brain", search: { think: "chat-1:1" } });
    });
    await untilShown("table");
    const played = document.activeElement === panel;
    bar.remove();
    panel.remove();
    expect({ arrived, played }).toStrictEqual({ arrived: true, played: true });
  });

  it("takes no key pressed with Shift, Ctrl, Alt or Meta held, nor one that composes text", async () => {
    const router = await brainOn(
      "/brain?region=occipital&note=team-finance",
      withToolQuestion()
    );
    await untilShown("[data-region-view] h1");
    const pressed = [
      ["ArrowRight", { shiftKey: true }],
      ["End", { shiftKey: true }],
      ["Enter", { shiftKey: true }],
      ["ArrowRight", { altKey: true }],
      ["ArrowRight", { ctrlKey: true }],
      ["Escape", { metaKey: true }],
      ["ArrowRight", { isComposing: true }],
    ] as const;
    const kept = pressed.map(([key, held]) => press(key, undefined, held));
    await act(async () => {
      await Promise.resolve();
    });
    expect({
      kept,
      focus: focusRead(),
      search: router.state.location.searchStr,
      path: router.state.location.pathname,
    }).toStrictEqual({
      kept: pressed.map(() => true),
      focus: "A Finance",
      search: "?region=occipital&note=team-finance",
      path: "/brain",
    });
  });

  it("says a note in the preview once it is chosen, not the one the page opened with", async () => {
    await brainOn(
      "/brain?region=occipital&note=cand-invoices",
      withToolQuestion()
    );
    await untilShown("[data-region-view] h1");
    const opened = { focus: focusRead(), said: saidRead() };
    await pressedHere("ArrowLeft");
    expect({ opened, chosen: saidRead() }).toStrictEqual({
      opened: { focus: "A Supplier invoice approval", said: "" },
      chosen: "In the preview: Finance",
    });
  });

  it("opens the note Enter is pressed on, a tile's or a heading's, and chooses one by a click in place", async () => {
    const router = await brainOn("/brain?region=occipital", withToolQuestion());
    await untilShown("h1");
    const entries = router.history.length;
    await clickOn(noteLink("cand-invoices"));
    const clicked = {
      note: router.state.location.search.note,
      preview: previewRead(),
      current: noteLink("cand-invoices")?.getAttribute("aria-current"),
      // Chosen in place: Back leads where it led before.
      entries: router.history.length - entries,
    };
    focusOn(noteLink("cand-invoices"));
    const tileLeft = press("Enter", document.activeElement ?? document.body);
    await act(async () => {
      await Promise.resolve();
    });
    const tile = router.state.location.pathname;
    await act(async () => {
      await router.navigate({ to: "/brain", search: { region: "occipital" } });
    });
    await untilShown("[data-region-view] h1");
    focusOn(noteLink("team-finance"));
    press("Enter", document.activeElement ?? document.body);
    await act(async () => {
      await Promise.resolve();
    });
    expect({
      clicked,
      tileLeft,
      tile,
      heading: router.state.location.pathname,
    }).toStrictEqual({
      clicked: {
        note: "cand-invoices",
        preview: "Supplier invoice approval",
        current: "page",
        entries: 0,
      },
      // The link's own way, choosing it again, is not taken.
      tileLeft: false,
      tile: "/brain/cand-invoices",
      heading: "/brain/team-finance",
    });
  });

  it("says under the drawing which regions it draws a sample of, and where everything they hold is counted", async () => {
    const ws = testWorkspace();
    const team = ws.teamGroups[0]?.teamIds[0] ?? "";
    const [work] = ws.candidates;
    const [said] = ws.statements;
    const source = ws.sources.find((each) => each.kind === "document");
    if (work === undefined || said === undefined || source === undefined) {
      throw new Error("The test company has work, statements and documents");
    }
    const many = Array.from({ length: 800 }, (_, at) => ({
      ...work,
      id: `work-many-${String(at)}`,
      name: `Piece of work ${String(at)}`,
    }));
    await brainOn("/brain", {
      ...ws,
      candidates: [...ws.candidates, ...many],
      statements: [
        ...ws.statements,
        ...many.map((each, at) => ({
          ...said,
          id: `said-many-${String(at)}`,
          candidateId: each.id,
          teamIds: [team],
        })),
      ],
      sources: [
        ...ws.sources,
        ...Array.from({ length: 400 }, (_, at) => ({
          ...source,
          id: `src-many-${String(at)}`,
          title: `Document ${String(at)}`,
        })),
      ],
    });
    await untilShown("[data-brain-map]");
    const column = document.querySelector("[data-brain-map]")?.parentElement;
    expect(
      [...(column?.children ?? [])]
        .map((line) => line.textContent)
        .filter((line) => line.includes("sample"))
    ).toStrictEqual([
      "Front office holds more than the drawing has room for, so it draws a sample of it. The list of regions counts it all.",
      "What came in holds more than the drawing has room for, so it draws a sample of it. Sources lists every source, and the list of regions counts its questions still open.",
    ]);
  });

  it("draws a brain nobody has been heard in: its outlines, its teams waiting, what is missing, and the one action that fills it", async () => {
    await brainOn("/brain", nobodyHeard(), {}, "admin");
    await untilShown("table");
    const action = [...document.querySelectorAll("a")].find(
      (link) => link.textContent === "Invite a team lead to an interview"
    );
    expect({
      marks: { known: inked("known"), waiting: inked("waiting") },
      outlines: document.querySelectorAll("[data-brain-map] path[data-region]")
        .length,
      said: document.body.textContent.includes(
        "The brain fills as people are heard."
      ),
      action: action?.getAttribute("href"),
    }).toStrictEqual({
      // Known: what the board said, and the one piece of work a document named; waiting: every team.
      marks: { known: 5, waiting: 6 },
      outlines: 6,
      said: true,
      action: "/settings/interviews",
    });
  });

  it("asks for no frame and sets no timer at rest, whatever the pointer, the keys and the clicks did before, under less motion", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation(
      (query: string): MediaQueryList => {
        const list = new EventTarget();
        return Object.assign(list, {
          matches: query === "(prefers-reduced-motion: reduce)",
          media: query,
          onchange: null,
          addListener: () => {},
          removeListener: () => {},
        });
      }
    );
    const router = await brainOn("/brain", withToolQuestion());
    await untilShown("table");
    pointAt("Back office");
    press("ArrowRight");
    await clickOn(nameOnMap("Back office"));
    await untilShown("h1");
    press("ArrowRight");
    // The render measured: back on the whole brain, with the clock the test's own from before it,
    // so whatever the page asks for after it is counted. Run until nothing is left, a loop would
    // ask again and again; at rest nothing is ever waiting.
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "setInterval",
        "clearInterval",
        "requestAnimationFrame",
        "cancelAnimationFrame",
      ],
    });
    const frames = vi.spyOn(window, "requestAnimationFrame");
    const intervals = vi.spyOn(window, "setInterval");
    await act(async () => {
      await router.navigate({ to: "/brain", search: {} });
    });
    await untilShown("table");
    act(() => {
      vi.runAllTimers();
    });
    expect({
      frames: frames.mock.calls.length,
      intervals: intervals.mock.calls.length,
      waiting: vi.getTimerCount(),
    }).toStrictEqual({ frames: 0, intervals: 0, waiting: 0 });
  });

  it("asks for no frame once a thought has played and ended, holds no key there, and draws again when one comes", async () => {
    // The frames and their clock the test's own from before the dive is drawn.
    vi.useFakeTimers({
      toFake: ["requestAnimationFrame", "cancelAnimationFrame", "performance"],
    });
    const router = await brainOn(
      "/brain?think=chat-1:1",
      withToolQuestion(),
      coreWithThinking()
    );
    await untilShown('[data-shown="true"]:has(> canvas)');
    // The thought plays for a while.
    act(() => {
      vi.advanceTimersByTime(500);
    });
    const playing = vi.getTimerCount();
    // The thought put away: the dive fades, and then nothing is left waiting for a frame.
    await act(async () => {
      await router.navigate({ to: "/brain", search: {} });
    });
    await untilShown("table");
    act(() => {
      vi.runAllTimers();
    });
    const ended = vi.getTimerCount();
    const restingInert = document
      .querySelector('[data-shown="false"]:has(> canvas)')
      ?.hasAttribute("inert");
    const frames = vi.spyOn(window, "requestAnimationFrame");
    await act(async () => {
      await router.navigate({ to: "/brain", search: { think: "chat-1:1" } });
    });
    await untilShown('[data-shown="true"]:has(> canvas)');
    expect({
      playing,
      ended,
      restingInert,
      drawsAgain: frames.mock.calls.length > 0,
      inertAgain: document
        .querySelector('[data-shown="true"]:has(> canvas)')
        ?.hasAttribute("inert"),
    }).toStrictEqual({
      playing: 1,
      ended: 0,
      restingInert: true,
      drawsAgain: true,
      inertAgain: false,
    });
  });
});
