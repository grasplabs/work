// @vitest-environment happy-dom
import type { Workspace } from "@grasp-os/shared/brain";
import type { ChatMessage, ChatUpdate } from "@grasp-os/shared/chat";
import type { Identity } from "@grasp-os/shared/rpc";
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
import { afterEach, describe, expect, it } from "vite-plus/test";

import { FrameLevels } from "../frame/sidebar.tsx";
import { Route as indexRoute } from "../routes/_shell.brain.index.tsx";
import { Route as sectionRoute } from "../routes/_shell.brain.sections.$sectionId.tsx";
import { Route as brainRoute } from "../routes/_shell.brain.tsx";
import { untilShown } from "../test-dom.ts";
import { useBrainSection } from "./brain-section.tsx";
import { buildBrain } from "./brain.ts";
import { testWorkspace } from "./test-workspace.ts";

// The whole brain's page, as a person reads and uses its list without a
// pointer: a row per region the company fills and one for the tools, each
// counted; each row a link in the page's order, which goes into it; the
// arrow keys and the rows lighting the same region. And the list of tools
// the tools' row leads to, which marks the tools a question still open names.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The pages' own code, which their routes' components bring in files of their
// own (the router plugin's code splitting): fetched while this file loads,
// before any hook or test runs, so none of the time one is given goes to it,
// however busy the machine is.
await brainRoute.options.component?.preload?.();
await indexRoute.options.component?.preload?.();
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
        step: "notAsked",
        question: "May the CRM hold customers' complaints?",
        owner: "Head of IT",
        sourceId: "src-service",
        about: ["tool-crm"],
      },
    ],
  };
};

const identity: Identity = {
  userId: "me",
  email: "me@acme.test",
  name: "Me",
  role: "user",
  teams: [],
  staff: false,
  expiresAt: "2099-01-01T00:00:00.000Z",
};

/** The page the person came to the Brain from, where Back leads. */
const elsewhere = { href: "/chat", pathname: "/chat", search: {} };

/** The sidebar while the Brain is open: its level, as the frame draws it. */
const BrainSidebar = () => (
  <FrameLevels section={useBrainSection(identity, elsewhere)}>
    {null}
  </FrameLevels>
);

/** The Brain's own pages, at `start`, from `workspace`: the whole brain and a part's page. */
const brainOn = async (
  start: string,
  workspace: Workspace,
  core: object = {}
) => {
  const top = createRootRoute({
    component: () => (
      <SidebarProvider>
        <BrainSidebar />
        <Outlet />
      </SidebarProvider>
    ),
  });
  // The shell's part: someone signed in, in the page's context.
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: { userId: "me", role: "member" } }),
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
  const indexAt = { path: "/", getParentRoute: () => brain };
  // SAFETY: as above.
  const index = indexRoute.update(
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    indexAt as Parameters<typeof indexRoute.update>[0]
  );
  const sectionAt = {
    path: "sections/$sectionId",
    getParentRoute: () => brain,
  };
  // SAFETY: as above.
  const section = sectionRoute.update(
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    sectionAt as Parameters<typeof sectionRoute.update>[0]
  );
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([brain.addChildren([index, section])]),
    ]),
    history: createMemoryHistory({ initialEntries: [start] }),
    context: { core },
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

/** A key pressed where focus is, the page itself unless named: whether the page left it to the browser. */
const press = (key: string, on: Element = document.body): boolean => {
  let kept = true;
  act(() => {
    kept = on.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })
    );
  });
  return kept;
};

/** A listener that takes the key itself, as a widget does. */
const handled = (event: Event) => {
  event.preventDefault();
};

/** A region's name on the brain, as its button. */
const nameOnMap = (name: string): HTMLButtonElement => {
  const found = [
    ...document.querySelectorAll<HTMLButtonElement>("[data-brain-map] button"),
  ].find((button) => button.textContent.startsWith(name));
  if (found === undefined) {
    throw new Error(`No name ${name} on the brain`);
  }
  return found;
};

/** The regions' names on the brain that stand lifted. */
const liftedOnMap = (): string[] =>
  [...document.querySelectorAll("[data-brain-map] button[data-lifted]")].map(
    (button) =>
      rowLinks().find((link) => button.textContent.startsWith(link.textContent))
        ?.textContent ?? ""
  );

/** What the map and the list light, by name. */
const litNow = () => ({ map: liftedOnMap(), list: litRows() });

/** The pointer coming to rest on a region's name on the brain. */
const pointAt = (name: string) => {
  act(() => {
    nameOnMap(name).dispatchEvent(
      new PointerEvent("pointerover", { bubbles: true })
    );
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

/** Enter where focus is not on a control: what the page goes into. */
const enterGoes = async (
  router: Awaited<ReturnType<typeof brainOn>>
): Promise<string> => {
  press("Enter");
  await act(async () => {
    await Promise.resolve();
  });
  return `${router.state.location.pathname} ${String(router.state.location.search.region)}`;
};

/** A chat in which Grasp showed its thinking in the brain, on a core that answers its watch. */
const coreWithThinking = () => {
  const at = "2026-12-10T09:00:00.000Z";
  const messages: ChatMessage[] = [
    { id: 1, role: "user", text: "Same pain anywhere?", at },
    {
      id: 2,
      role: "result",
      callId: "c1",
      text: "Shown in the brain.",
      failed: false,
      thinking: {
        text: "Reading what each team says slows it down",
        notes: ["team-service", "team-mortgage"],
        shape: "same-pain",
        move: "teams",
      },
      at,
    },
  ];
  const chats = {
    watch: async (
      _chatId: string,
      _after: number | null,
      onUpdate: (update: ChatUpdate) => void
    ) => {
      onUpdate({
        messages,
        partial: null,
        running: false,
        stopped: null,
        cutOff: false,
        worked: [],
        seenUpTo: 2,
      });
      return await Promise.withResolvers<never>().promise;
    },
    markRead: async () => await Promise.resolve(0),
  };
  return {
    withSession: async <T,>(
      run: (session: { chats: typeof chats }) => Promise<T>
    ): Promise<T> => await run({ chats }),
  };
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
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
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

  it("steps through the regions with the arrow keys on the page, leaves them to a row with focus, and goes into the region a row names", async () => {
    const router = await brainOn("/brain", withToolQuestion());
    await untilShown("table");
    // From none lit, back is the last region, and on round to the first.
    press("ArrowLeft");
    const last = litRows();
    press("ArrowRight");
    press("ArrowRight");
    const stepped = litRows();
    const back = rowLinks().find((link) => link.textContent === "Back office");
    act(() => {
      back?.focus();
    });
    // The row focused lights its region on the brain, and in the list; the keys' choice is let go.
    const focused = litRows();
    // On a row the arrows are the browser's: Tab moves between the rows.
    const onRow = back === undefined ? false : press("ArrowRight", back);
    const stillFocused = litRows();
    act(() => {
      back?.blur();
    });
    // An arrow something else already took is not the page's either.
    document.body.addEventListener("keydown", handled, { once: true });
    press("ArrowRight");
    const afterHandled = litRows();
    await act(async () => {
      back?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, button: 0 })
      );
      await Promise.resolve();
    });
    expect({
      last,
      stepped,
      focused,
      onRow,
      stillFocused,
      afterHandled,
      at: router.state.location.pathname,
      region: router.state.location.search.region,
    }).toStrictEqual({
      last: ["What came in"],
      stepped: ["Front office"],
      focused: ["Back office"],
      onRow: true,
      stillFocused: ["Back office"],
      afterHandled: [],
      at: "/brain",
      region: "occipital",
    });
  });

  it("lets go of a region named on the brain once it was gone into", async () => {
    const router = await brainOn("/brain", withToolQuestion());
    await untilShown("table");
    const pill = [
      ...document.querySelectorAll<HTMLButtonElement>(
        "[data-brain-map] button"
      ),
    ].find((button) => button.textContent.startsWith("Back office"));
    act(() => {
      pill?.focus();
    });
    const named = litRows();
    await act(async () => {
      pill?.click();
      await Promise.resolve();
    });
    const inside = router.state.location.search.region;
    // Out again by the keys: the region gone into is no longer named.
    press("Escape");
    await untilShown("table");
    const out = litRows();
    press("ArrowRight");
    expect({ named, inside, out, stepped: litRows() }).toStrictEqual({
      named: ["Back office"],
      inside: "occipital",
      out: [],
      stepped: ["Board"],
    });
  });

  it("keeps the region named on the brain lit while its name has the focus: the arrows are the name's own", async () => {
    const router = await brainOn("/brain", withToolQuestion());
    await untilShown("table");
    const back = nameOnMap("Back office");
    focusOn(back);
    const kept = press("ArrowRight", back);
    const lit = litNow();
    // Enter on the name is the name's own: the button goes into its region.
    const enterKept = press("Enter", back);
    await act(async () => {
      back.click();
      await Promise.resolve();
    });
    expect({
      kept,
      lit,
      enterKept,
      region: router.state.location.search.region,
    }).toStrictEqual({
      kept: true,
      lit: { map: ["Back office"], list: ["Back office"] },
      enterKept: true,
      region: "occipital",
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
    press("ArrowRight");
    focusOn(rowLink("Back office"));
    const tabbedAfterKeys = litNow();
    expect({
      tabbed,
      left,
      tabbedAfterKeys,
      goes: await enterGoes(router),
    }).toStrictEqual({
      tabbed: { map: ["Board"], list: ["Board"] },
      left: { map: [], list: [] },
      tabbedAfterKeys: { map: ["Back office"], list: ["Back office"] },
      goes: "/brain occipital",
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

  it("lights a region's name the focus comes to on the brain, though the pointer lifted it before the keys moved on", async () => {
    const router = await brainOn("/brain", withToolQuestion());
    await untilShown("table");
    pointAt("Front office");
    press("ArrowRight");
    const stepped = litNow();
    focusOn(nameOnMap("Front office"));
    expect({
      stepped,
      tabbed: litNow(),
      goes: await enterGoes(router),
    }).toStrictEqual({
      stepped: { map: ["Back office"], list: ["Back office"] },
      tabbed: { map: ["Front office"], list: ["Front office"] },
      goes: "/brain parietal",
    });
  });

  it("leaves the arrows alone while Grasp's thinking is shown over the brain", async () => {
    await brainOn(
      "/brain?think=chat-1:1",
      withToolQuestion(),
      coreWithThinking()
    );
    await untilShown("table");
    // Grasp's thinking, drawn over the brain once its chat is read: its dive shows.
    await untilShown('[data-brain-map] > [data-shown="true"]');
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
