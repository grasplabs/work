// @vitest-environment happy-dom
import type {
  Agent,
  AgentDetails,
  AgentInput,
  AgentSettings,
  AgentWake,
} from "@grasp-os/shared/agents";
import { companyToolClasses } from "@grasp-os/shared/connect";
import type { InstructionFileRef } from "@grasp-os/shared/instruction-files";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { durations } from "@grasp-os/ui/lib/tokens.values";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  useSearch,
  createRouter,
  lazyRouteComponent,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useState } from "react";
import type { ComponentProps, ReactNode } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import {
  afterEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";

import { forgetActiveChats } from "../chat/active-chat.ts";
import { GlobalChatProvider } from "../chat/global-chat.tsx";
import { CoreTimeoutError } from "../core.ts";
import { InFrame } from "../frame/in-frame.ts";
import { Route as NewAgentRoute } from "../routes/_shell.agents.new.tsx";
import { AgentPage } from "./agent-page.tsx";
import type { FirstAgentAccess } from "./agent-page.tsx";
import { AgentsOverview } from "./agents-overview.tsx";
import { OwnAgentsCard } from "./own-agents-admin.tsx";
import { agentsTabOf } from "./tabs.tsx";
import type { AgentsTab, AgentTab } from "./tabs.tsx";

// The Agents page and one agent's page, on what their routes read from
// core. These start from the ways the pages can fail: someone who isn't an
// admin shown agents that aren't theirs, or a way to change one; a way to
// a chat with an agent, which answers in none yet; a paused agent passed
// off as on; an agent that answers nobody else listed among the
// organization's, or the other way round; a change that sends core less
// than the whole agent and so wipes what wasn't on the card; a person's own agent shown to
// anyone else, or what it is told shown to an admin.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

await NewAgentRoute.options.component?.preload?.();

const teams = [
  { teamId: "team-finance", name: "Finance" },
  { teamId: "team-sales", name: "Sales" },
];

const agentOf = (id: string, name: string, change: Partial<Agent>): Agent => ({
  id,
  name,
  face: "orb-evergreen",
  job: `${name}'s job.`,
  ownerId: null,
  offeredAt: null,
  madeBy: null,
  modelRole: null,
  model: null,
  state: "on",
  changedBy: null,
  changedAt: null,
  ...change,
});

const stephen = agentOf("organization", "Stephen", {});
const claire = agentOf("agent-claire", "Claire", { job: "Chases invoices." });
const milan = agentOf("agent-milan", "Milan", { state: "paused" });

const settingsOf = (
  audience: AgentSettings["audience"],
  on: number
): AgentSettings => ({
  on: true,
  audience,
  classes: companyToolClasses.map((toolClass, index) => ({
    toolClass,
    audience: index < on ? { who: "asClass" } : { who: "nobody" },
  })),
});

const wake: AgentWake = {
  id: "wake-1",
  agentId: claire.id,
  cron: "30 7 * * 1-5",
  timeZone: "Europe/Amsterdam",
  personId: "user-anna",
  opening: "Look for overdue invoices.",
  state: "on",
  nextAt: "2026-11-13T06:30:00.000Z",
  lastAt: null,
  lastOutcome: null,
};

/** A wake-up whose last run didn't start: no AI provider was connected. */
const failedWake: AgentWake = {
  ...wake,
  id: "wake-2",
  agentId: stephen.id,
  nextAt: null,
  state: "paused",
  lastAt: "2026-11-12T06:30:00.000Z",
  lastOutcome: "model.no_provider",
};

const managed: AgentDetails[] = [
  // The first agent's settings are Settings › Stephen's.
  { ...stephen, settings: null, wakes: [] },
  {
    ...claire,
    settings: settingsOf({ who: "teams", teams: ["team-finance"] }, 3),
    wakes: [wake],
  },
  { ...milan, settings: settingsOf({ who: "nobody" }, 0), wakes: [] },
];

/** Every agent has an audience. */
const allShared = managed.map((agent) =>
  agent.id === milan.id
    ? { ...agent, settings: settingsOf({ who: "everyone" }, 0) }
    : agent
);

/** What the admin's read has of the agent `id`. */
const managedOf = (id: string) => managed.find((agent) => agent.id === id);

/** The first agent's access, as core keeps it for a company that changed nothing. */
const firstAccess: FirstAgentAccess = {
  reach: {
    on: true,
    audience: { who: "everyone" },
    changedBy: null,
    changedAt: null,
    places: [],
    apps: [],
    teams,
  },
  classes: [],
  week: null,
  workflows: null,
};

/** Anna, one of the company's people. */
const anna = {
  userId: "user-anna",
  name: "Anna de Vries",
  email: "anna@acme.test",
  role: "user" as const,
  joinedAt: "2026-01-05T09:00:00.000Z",
  suspension: null,
};

let root: Root | undefined;
/** The router of the page `mounted` drew: what the sidebar asks to read every page again. */
let shownRouter: { invalidate: () => Promise<void> } | undefined;

/** What core was asked to change, in order. */
type Asked = unknown[][];

/** The new agent's page as its route file has it, before a test holds its code. */
const newAgentPage = NewAgentRoute.options.component;

/**
 * `shown` on a page of its own, with core's connections faked to keep what
 * is asked. The new agent's page has its code once `code` is in, as the
 * router loads a page split into a file of its own.
 */
const mounted = async (
  shown: ReactNode,
  ownAgents: () => { on: boolean } | Promise<{ on: boolean }> = () => ({
    on: true,
  }),
  history = createMemoryHistory({ initialEntries: ["/agents"] }),
  code?: Promise<unknown>
): Promise<Asked> => {
  const asked: Asked = [];
  const connections = {
    ownAgents: async () => {
      asked.push(["own"]);
      return await Promise.resolve([]);
    },
    agents: async () => {
      asked.push(["managed"]);
      return await Promise.resolve([]);
    },
    changeAgent: async (id: string, input: AgentInput) => {
      await Promise.resolve();
      asked.push(["change", id, input]);
    },
    setAgentPaused: async (id: string, paused: boolean) => {
      await Promise.resolve();
      asked.push(["paused", id, paused]);
    },
    deleteAgent: async (id: string) => {
      await Promise.resolve();
      asked.push(["deleted", id]);
    },
    adoptAgent: async (id: string) => {
      await Promise.resolve();
      asked.push(["adopted", id]);
    },
    declineAgent: async (id: string) => {
      await Promise.resolve();
      asked.push(["declined", id]);
    },
  };
  const instructions = {
    save: async (saved: {
      file: InstructionFileRef;
      change: string;
      text: string;
      after: number;
    }) => {
      await Promise.resolve();
      asked.push(["told", saved.file, saved.text, saved.after]);
      return { version: saved.after + 1 };
    },
  };
  const orgSettings = {
    ownAgents: async () => {
      asked.push(["setting"]);
      return await ownAgents();
    },
    updateOwnAgents: async (settings: { on: boolean }) => {
      await Promise.resolve();
      asked.push(["own agents", settings]);
      return settings;
    },
  };
  const chats = {
    offered: async () =>
      await Promise.resolve({ models: ["openai/gpt-5"], efforts: {} }),
  };
  const core = {
    // A connection is open: a read that only hung is read again at once.
    connected: true,
    onConnected: () => () => {},
    withSession: async <T,>(
      action: (session: {
        connections: typeof connections;
        instructions: typeof instructions;
        orgSettings: typeof orgSettings;
        chats: typeof chats;
      }) => Promise<T>
    ): Promise<T> =>
      await action({ connections, instructions, orgSettings, chats }),
  };
  const rootRoute = createRootRoute();
  // Grasp's chat goes from page to page in the shell; the new agent's page is in it.
  const shell = createRoute({
    id: "_shell",
    getParentRoute: () => rootRoute,
    beforeLoad: () => ({ identity: anna }),
    component: () => (
      <SidebarProvider>
        <GlobalChatProvider>
          <Outlet />
        </GlobalChatProvider>
      </SidebarProvider>
    ),
  });
  const overview = createRoute({
    getParentRoute: () => shell,
    path: "/agents",
    component: () => <main>{shown}</main>,
    validateSearch: (search: Record<string, unknown>) => ({
      tab: agentsTabOf(search.tab),
    }),
  });
  // Place the file route under the shell as the generated tree does.
  const location = {
    path: "/agents/new",
    getParentRoute: () => shell,
    component:
      code === undefined
        ? newAgentPage
        : lazyRouteComponent(async () => {
            await code;
            return { default: newAgentPage };
          }),
  };
  // SAFETY: the path and parent the generated route tree gives this route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const create = NewAgentRoute.update(location as never);
  const router = createRouter({
    routeTree: rootRoute.addChildren([shell.addChildren([overview, create])]),
    history,
    context: { core },
    // A page that would show something while it loads shows it at once.
    defaultPendingMs: 0,
    defaultPendingMinMs: 0,
  });
  shownRouter = router;
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <InFrame value>
          <RouterProvider router={router} />
        </InFrame>
      </I18nProvider>
    );
    await router.load();
  });
  return asked;
};

/** Lets every pending promise and render settle. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

const press = async (element: Element | null | undefined) => {
  if (!(element instanceof HTMLElement)) {
    throw new TypeError("Nothing to press");
  }
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};

/** The agent page's "…" button in its heading. */
const moreButton = (): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("button")].find((each) =>
    (each.getAttribute("aria-label") ?? "").startsWith("More for")
  );

/** The open menu's item whose words start with `words`. */
const menuItem = (words: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("[role='menuitem']")].find(
    (each) => each.textContent.trim().startsWith(words)
  );

/** The agents' names, as the rows start with them. */
const names = ["Stephen", "Claire", "Milan", "Scribe", "Idle"];

/** Each card, the person's own first, as its name, where it leads, and any way to a chat. */
const cards = () =>
  [
    ...document.querySelectorAll(
      "ul[aria-label='Your agents'] > li:not([data-slot=agent-new]), ul[aria-label='Agents'] > li:not([data-slot=agent-new])"
    ),
  ].map((row) => {
    const text = row.textContent ?? "";
    const links = [...row.querySelectorAll("a")].map((link) =>
      link.getAttribute("href")
    );
    return {
      name: names.find((name) => text.includes(name)),
      to: links.find((href) => href?.startsWith("/agents/") === true),
      chat: links.filter((href) => href?.startsWith("/?agent=") === true),
      text,
      // Its Orb, as it is drawn: its colour, and how it stands.
      orb: row.querySelector<HTMLElement>("[data-slot='agent-orb']")?.dataset,
    };
  });

/** No agents of the person's own. */
const noneOwn: readonly Agent[] = [];

/**
 * The Agents page as its route shows it: the tab chosen is kept, as the
 * address keeps it, starting from the one the address names (`at`).
 */
const Overview = ({
  at,
  own = noneOwn,
  makesOwn = false,
  ...page
}: Omit<
  ComponentProps<typeof AgentsOverview>,
  "tab" | "onTab" | "own" | "makesOwn"
> &
  Partial<Pick<ComponentProps<typeof AgentsOverview>, "own" | "makesOwn">> & {
    at?: AgentsTab;
  }) => {
  const search = useSearch({ strict: false });
  const [tab, setTab] = useState(at);
  return (
    <AgentsOverview
      {...page}
      makesOwn={makesOwn}
      onTab={setTab}
      own={own}
      tab={tab ?? agentsTabOf(search.tab)}
    />
  );
};

const notice = () => document.querySelector("[role=note]")?.textContent;

/** The overview's tabs, by their words, and which is chosen. */
const tabs = () =>
  [...document.querySelectorAll("[role='tab']")].map((tab) => ({
    name: tab.getAttribute("aria-label") ?? tab.textContent,
    chosen: tab.getAttribute("aria-selected") === "true",
  }));

/** The overview's tab named `name`. */
const tabNamed = (name: string) =>
  [...document.querySelectorAll("[role='tab']")].find(
    (tab) => tab.textContent === name
  );

/** The button named `name` on the open tab, or outside the tabs. */
const buttonNamed = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (each) =>
      each.textContent?.trim() === name && each.closest("[hidden]") === null
  );

/**
 * The button whose words start with `words`: a dialog's action also
 * holds the words it shows while working or failed, unseen.
 */
const buttonStarting = (words: string) =>
  [...document.querySelectorAll("button")].find((each) =>
    each.textContent?.trim().startsWith(words)
  );

/** What the new agent's stage shows right now: its heading, and what its chat's box holds. */
const stageSnapshot = () => ({
  heading: document.querySelector("h1")?.textContent,
  box: document.querySelector('[role="textbox"]')?.textContent,
});

/** Whether the page says it didn't load. */
const notLoaded = () =>
  document.body.textContent.includes("This page didn't load");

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

/** Checks that a disabled control stays focusable and explains why on focus and hover. */
const disabledTipState = async (button: HTMLButtonElement) => {
  const attrs = {
    ariaDisabled: button.getAttribute("aria-disabled"),
    dataDisabled: button.dataset.disabled !== undefined,
    nativeDisabled: button.disabled,
    tabIndex: button.tabIndex,
  };

  await act(async () => {
    document.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Tab", bubbles: true })
    );
    button.focus();
    await Promise.resolve();
  });
  const onFocus = {
    focused: document.activeElement === button,
    tooltip: openTooltip()?.textContent,
    description: descriptionOf(button),
  };

  vi.useFakeTimers();
  onTestFinished(() => {
    vi.useRealTimers();
  });
  await act(async () => {
    button.blur();
    vi.advanceTimersByTime(durations.tooltipLeave + 50);
    await Promise.resolve();
  });
  const afterBlur = openTooltip();

  await act(async () => {
    button.dispatchEvent(
      new PointerEvent("pointerenter", { pointerType: "mouse" })
    );
    vi.advanceTimersByTime(durations.tooltipDelay + 50);
    await Promise.resolve();
  });
  const onHover = {
    tooltip: openTooltip()?.textContent,
    description: descriptionOf(button),
  };
  await act(async () => {
    button.dispatchEvent(
      new PointerEvent("pointerleave", { pointerType: "mouse" })
    );
    vi.advanceTimersByTime(durations.tooltipLeave + 50);
    await Promise.resolve();
  });
  vi.useRealTimers();

  return { attrs, onFocus, afterBlur, onHover };
};

/** Whether the grid named `label` opens on New agent's link or disabled button, and whether the header holds a link. */
const firstOf = (label: string) => {
  const item = document.querySelector(`ul[aria-label='${label}'] > li`);
  return {
    first: item?.querySelector("a")?.getAttribute("href") ?? null,
    disabledButton:
      item?.querySelector<HTMLButtonElement>(
        "button[data-slot='agent-card-new']"
      ) ?? null,
    header: document.querySelector("[data-slot='page-header'] a") !== null,
  };
};

/** `shown` on a page of its own, after the last one. */
const remounted = async (
  shown: ReactNode,
  history = createMemoryHistory({ initialEntries: ["/agents"] })
): Promise<void> => {
  act(() => {
    root?.unmount();
  });
  document.body.replaceChildren();
  await mounted(shown, undefined, history);
};

/** Clicks and presses Enter on a disabled control to verify it does not navigate. */
const pressAndEnter = async (button: HTMLButtonElement): Promise<void> => {
  await act(async () => {
    button.click();
    button.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      })
    );
    button.dispatchEvent(
      new KeyboardEvent("keyup", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      })
    );
    await Promise.resolve();
  });
  await settled();
};

/** One agent's page, as its route shows it. */
const page = (agent: Agent, tab: AgentTab) => (
  <AgentPage
    agent={agent}
    documents={[]}
    first={agent.id === stephen.id}
    firstAccess={agent.id === stephen.id ? firstAccess : undefined}
    instructions={{ version: 3, text: `${agent.name}'s instructions.` }}
    models={["anthropic/claude-sonnet-4-5", "anthropic/claude-opus-4-6"]}
    people={[]}
    settings={managedOf(agent.id)?.settings ?? undefined}
    tab={tab}
    teams={teams}
    userId="user-admin"
    wakes={managedOf(agent.id)?.wakes ?? []}
  />
);

describe("the company's agents, on pages of their own", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    forgetActiveChats();
    localStorage.clear();
    sessionStorage.clear();
  });

  describe("the Agents page", () => {
    it("shows someone who isn't an admin none of the company's agents, a disabled focusable New agent with tooltip when own agents are off, and says agents don't answer yet", async () => {
      const history = createMemoryHistory({ initialEntries: ["/agents"] });
      await mounted(
        <Overview
          makes={false}
          makesOwn={false}
          managed={undefined}
          own={[]}
        />,
        undefined,
        history
      );
      const text = document.body.textContent ?? "";
      const newAgent = buttonNamed("New agent");
      if (!(newAgent instanceof HTMLButtonElement)) {
        throw new TypeError("Missing disabled New agent button");
      }
      await pressAndEnter(newAgent);
      const reason = "Own agents are turned off.";
      expect({
        title: document.querySelector("h1")?.textContent,
        cards: cards(),
        newAgentLink: document.querySelector("a[href='/agents/new']") !== null,
        stayedAt: history.location.pathname,
        chats: document.querySelector("a[href^='/?agent=']") !== null,
        tabs: tabs(),
        notice: text.includes("Agents don't answer in chats or Teams yet."),
      }).toStrictEqual({
        title: "No agents yet",
        cards: [],
        newAgentLink: false,
        stayedAt: "/agents",
        chats: false,
        tabs: [],
        notice: true,
      });
      await expect(disabledTipState(newAgent)).resolves.toStrictEqual({
        attrs: {
          ariaDisabled: "true",
          dataDisabled: true,
          nativeDisabled: false,
          tabIndex: 0,
        },
        onFocus: { focused: true, tooltip: reason, description: reason },
        afterBlur: undefined,
        onHover: { tooltip: reason, description: reason },
      });
    });

    it("shows a person their own agents alone, each opening its page and none a chat, and offers to make one", async () => {
      const scribe = agentOf("agent-scribe", "Scribe", { ownerId: "user-me" });
      const idle = agentOf("agent-idle", "Idle", {
        ownerId: "user-me",
        state: "paused",
      });
      await mounted(
        <Overview
          makes={false}
          makesOwn
          managed={undefined}
          own={[scribe, idle]}
        />
      );
      const [scribesCard, idlesCard] = cards();
      const text = document.body.textContent ?? "";
      expect({
        cards: cards().map(({ name, to, chat }) => ({ name, to, chat })),
        groups: ["Yours", "Only you see and ask these.", "Your company's"].map(
          (words) => text.includes(words)
        ),
        scribe: scribesCard?.text,
        paused: idlesCard?.text.includes("Paused"),
        // A paused agent's Orb sleeps; one at work stands awake.
        asleep: [scribesCard?.orb?.state, idlesCard?.orb?.state],
        newAgent: document.querySelector("a[href='/agents/new']") !== null,
      }).toStrictEqual({
        cards: [
          { name: "Scribe", to: "/agents/agent-scribe", chat: [] },
          { name: "Idle", to: "/agents/agent-idle", chat: [] },
        ],
        // Never the company's, whom nobody asks yet.
        groups: [true, true, false],
        scribe: "ScribeScribe's job.",
        paused: true,
        asleep: ["idle", "sleep"],
        newAgent: true,
      });
    });

    it.each([
      ["inbox", "Sort my new mail, and draft replies to what is urgent."],
      [
        "meetings",
        "Before each meeting, tell me who is coming and what is still open.",
      ],
      [
        "report",
        "Write a short report each week on what got done, what is late and what needs a decision.",
      ],
    ])(
      "goes straight to the chat with %s in its box when arriving from a starting point",
      async (key, ask) => {
        await mounted(<Overview makes={false} makesOwn managed={undefined} />);
        await press(
          document.querySelector(`a[href='/agents/new?template=${key}']`)
        );
        expect(stageSnapshot()).toStrictEqual({
          heading: "New agent",
          box: ask,
        });
      }
    );

    it("opens on Meet your agent when the link names an unknown starting point", async () => {
      await mounted(
        null,
        undefined,
        createMemoryHistory({
          initialEntries: ["/agents/new?template=unknown"],
        })
      );
      expect(document.querySelector("h1")?.textContent).toBe("Meet your agent");
      expect(buttonNamed("Continue")).toBeInstanceOf(HTMLButtonElement);
    });

    it("opens Meet your agent from New agent with the living Orb and three value rows", async () => {
      const asked = await mounted(
        <Overview makes={false} makesOwn managed={undefined} />
      );
      await press(document.querySelector("a[href='/agents/new']"));
      expect({
        asked,
        notice: notice(),
        heading: document.querySelector("h1")?.textContent,
        orb:
          document.querySelector(
            "[data-slot='new-agent-head'] [data-slot='agent-orb']"
          ) !== null,
        rows: [
          "Built for real work",
          "Connected to your tools",
          "Always in your control",
        ].map((title) => document.body.textContent.includes(title)),
      }).toStrictEqual({
        asked: [["setting"]],
        // The Agents pages say it; the onboarding stage doesn't stand under it.
        notice: undefined,
        heading: "Meet your agent",
        orb: true,
        rows: [true, true, true],
      });
    });

    it("draws the living Orb as New agent is pressed, while core is still answering, and reveals Meet your agent once it has", async () => {
      const answer = Promise.withResolvers<{ on: boolean }>();
      await mounted(
        <Overview makes={false} makesOwn managed={undefined} />,
        async () => await answer.promise
      );
      // Pressed with no pointer resting on it first: nothing was read ahead.
      await press(document.querySelector("a[href='/agents/new']"));
      const head = document.querySelector("[data-slot='new-agent-head']");
      const waiting = {
        orb: head?.querySelector("[data-slot='agent-orb']") !== null,
        heading: document.querySelector("h1"),
      };
      answer.resolve({ on: true });
      await settled();
      expect({
        waiting,
        heading: document.querySelector("h1")?.textContent,
      }).toStrictEqual({
        waiting: { orb: true, heading: null },
        heading: "Meet your agent",
      });
    });

    it("keeps the Agents page whole until the new agent's page has its code, then opens it", async () => {
      const code = Promise.withResolvers<boolean>();
      await mounted(
        <Overview makes={false} makesOwn managed={undefined} />,
        undefined,
        undefined,
        code.promise
      );
      await press(document.querySelector("a[href='/agents/new']"));
      const whileLoading = {
        agents: document.querySelector("a[href='/agents/new']") !== null,
        head: document.querySelector("[data-slot='new-agent-head']"),
      };
      code.resolve(true);
      await settled();
      expect({
        whileLoading,
        heading: document.querySelector("h1")?.textContent,
        orb:
          document.querySelector(
            "[data-slot='new-agent-head'] [data-slot='agent-orb']"
          ) !== null,
      }).toStrictEqual({
        whileLoading: { agents: true, head: null },
        heading: "Meet your agent",
        orb: true,
      });
    });

    it("keeps the setup stage while the page is read again, as the sidebar has it read when a chat changes", async () => {
      const again = Promise.withResolvers<{ on: boolean }>();
      let reads = 0;
      await mounted(
        <Overview makes={false} makesOwn managed={undefined} />,
        async () => {
          reads += 1;
          return reads === 1 ? { on: true } : await again.promise;
        }
      );
      await press(
        document.querySelector("a[href='/agents/new?template=inbox']")
      );
      const before = stageSnapshot();
      await act(async () => {
        await shownRouter?.invalidate();
      });
      await settled();
      const whileRead = stageSnapshot();
      again.resolve({ on: true });
      await settled();
      expect({
        reads,
        before,
        whileRead,
        after: stageSnapshot(),
      }).toStrictEqual({
        reads: 2,
        before: {
          heading: "New agent",
          box: "Sort my new mail, and draft replies to what is urgent.",
        },
        whileRead: before,
        after: before,
      });
    });

    it("says the page didn't load while it is read again, and reads once more only when asked", async () => {
      let reads = 0;
      const held = Promise.withResolvers<{ on: boolean }>();
      let hold = false;
      await mounted(
        <Overview makes={false} makesOwn managed={undefined} />,
        async () => {
          reads += 1;
          if (!hold) {
            throw new CoreTimeoutError(1000);
          }
          return await held.promise;
        }
      );
      await press(document.querySelector("a[href='/agents/new']"));
      await settled();
      // It hung with a connection open: read again once, by itself.
      const first = { reads, notLoaded: notLoaded() };
      hold = true;
      await press(buttonStarting("Try again"));
      const whileRead = {
        reads,
        notLoaded: notLoaded(),
        orb: document.querySelector("[data-slot='new-agent-head']"),
      };
      held.reject(new CoreTimeoutError(1000));
      await settled();
      await settled();
      expect({
        first,
        whileRead,
        after: { reads, notLoaded: notLoaded() },
      }).toStrictEqual({
        first: { reads: 2, notLoaded: true },
        whileRead: { reads: 3, notLoaded: true, orb: null },
        after: { reads: 3, notLoaded: true },
      });
    });

    it("reads the page again after core was out of reach", async () => {
      let offline = true;
      await mounted(
        <Overview makes={false} makesOwn managed={undefined} />,
        () => {
          if (offline) {
            throw new CoreTimeoutError(1000);
          }
          return { on: true };
        }
      );
      await press(document.querySelector("a[href='/agents/new']"));
      expect(
        document.querySelector("a[href='/agents']")?.textContent
      ).toContain("Agents");
      offline = false;
      await press(buttonStarting("Try again"));
      expect(document.querySelector("h1")?.textContent).toBe("Meet your agent");
    });

    it("returns a member to Agents when their organization turns off personal agents", async () => {
      const history = createMemoryHistory({ initialEntries: ["/agents"] });
      const asked = await mounted(
        <Overview makes={false} makesOwn managed={undefined} />,
        () => ({ on: false }),
        history
      );
      await press(document.querySelector("a[href='/agents/new']"));
      expect(asked).toStrictEqual([["setting"]]);
      expect(history.location.pathname).toBe("/agents");
    });

    it("shows an admin how many agents of their own each person has and what they cost, never their names, and turns them off", async () => {
      const asked = await mounted(
        <OwnAgentsCard
          admin={{
            on: true,
            people: [anna],
            usage: [
              {
                personId: "user-anna",
                agents: 2,
                month: "2026-11",
                spent: 1.5,
                spentBefore: 0,
                requests: 4,
              },
              {
                personId: "user-gone",
                agents: 1,
                month: "2026-11",
                spent: 0,
                spentBefore: 0,
                requests: 0,
              },
            ],
          }}
          editable={true}
        />
      );
      const text = document.body.textContent ?? "";
      const toggle = document.querySelector(
        "[role='switch'][aria-label='Allow personal agents']"
      );
      await press(toggle);
      expect({
        anna: text.includes("Anna de Vries") && text.includes("2 agents"),
        spent: text.includes("$1.50 this month"),
        gone: text.includes("Someone no longer in the company"),
        asked,
      }).toStrictEqual({
        anna: true,
        spent: true,
        gone: true,
        asked: [["own agents", { on: false }]],
      });
    });

    it("names nobody as gone where the company's people couldn't be read", async () => {
      await mounted(
        <OwnAgentsCard
          admin={{
            on: true,
            people: undefined,
            usage: [
              {
                personId: "user-anna",
                agents: 1,
                month: "2026-11",
                spent: 0,
                spentBefore: 0,
                requests: 0,
              },
            ],
          }}
          editable={true}
        />
      );
      const text = document.body.textContent ?? "";
      expect({
        unnamed: text.includes("Name not shown"),
        gone: text.includes("Someone no longer in the company"),
      }).toStrictEqual({ unnamed: true, gone: false });
    });

    it("says personal agents are paused while they are off, and that usage didn't load where core didn't say it", async () => {
      await mounted(
        <OwnAgentsCard
          admin={{ on: false, people: [anna], usage: undefined }}
          editable={true}
        />
      );
      const text = document.body.textContent ?? "";
      expect({
        checked: document
          .querySelector("[role='switch'][aria-label='Allow personal agents']")
          ?.getAttribute("aria-checked"),
        paused: text.includes("Paused — existing personal agents won't run"),
        notLoaded: text.includes("spend couldn't be loaded"),
      }).toStrictEqual({ checked: "false", paused: true, notLoaded: true });
    });

    it("shows an admin the agents people offered the company and who from, and takes one on or declines it", async () => {
      const offered = [
        agentOf("agent-scribe", "Scribe", {
          ownerId: "user-anna",
          offeredAt: "2026-11-13T09:00:00.000Z",
        }),
        agentOf("agent-idle", "Idle", {
          ownerId: "user-gone",
          offeredAt: "2026-11-13T10:00:00.000Z",
        }),
      ];
      const asked = await mounted(
        <Overview
          makes
          makesOwn
          managed={managed}
          offered={{ agents: offered, people: [anna] }}
          own={[]}
        />
      );
      const text = document.body.textContent ?? "";
      await press(
        document.querySelector("[aria-label='Take Scribe on for the company']")
      );
      const [, declineIdle] = [...document.querySelectorAll("button")].filter(
        (each) => each.textContent?.trim() === "Decline"
      );
      await press(declineIdle);
      expect({
        from: text.includes("From Anna de Vries"),
        gone: text.includes("From Someone no longer in the company"),
        asked,
      }).toStrictEqual({
        from: true,
        gone: true,
        asked: [
          ["adopted", "agent-scribe"],
          ["declined", "agent-idle"],
        ],
      });
    });

    it("shows an admin every agent of the company under Organization, with just the most important exception on each card", async () => {
      await mounted(
        <Overview
          makes
          at="organization"
          managed={managed.map((agent) =>
            agent.id === stephen.id ? { ...agent, wakes: [failedWake] } : agent
          )}
          // The admin isn't in Claire's teams; Milan is paused.
        />
      );
      // Stephen is the Orb in its own jade, awake; Milan, paused, asleep.
      const orb = document.querySelector<HTMLElement>(
        "a[href='/agents/organization'] [data-slot='agent-orb']"
      );
      const milans = cards().find(({ name }) => name === "Milan")?.orb;
      expect({
        palette: orb?.dataset.palette,
        colour: orb?.dataset.colour,
        state: orb?.dataset.state,
        milan: milans?.state,
      }).toStrictEqual({
        palette: "evergreen",
        colour: "#36BD7F",
        state: "idle",
        milan: "sleep",
      });
      const organization = {
        tabs: tabs(),
        cards: cards(),
        // New agent is the organization grid's first card.
        newAgent: document.querySelector("a[href='/agents/new']") !== null,
      };
      await press(tabNamed("My agents"));
      expect({
        organization: {
          tabs: organization.tabs,
          cards: organization.cards.map(({ name, to, chat }) => ({
            name,
            to,
            chat,
          })),
        },
        mine: cards(),
      }).toStrictEqual({
        organization: {
          tabs: [
            { name: "My agents", chosen: false },
            { name: "Organization, 3 agents", chosen: true },
          ],
          cards: [
            { name: "Stephen", to: "/agents/organization", chat: [] },
            { name: "Claire", to: "/agents/agent-claire", chat: [] },
            { name: "Milan", to: "/agents/agent-milan", chat: [] },
          ],
        },
        mine: [],
      });
      const [stephensCard, clairesCard, milansCard] = organization.cards;
      expect({
        claire: clairesCard?.text,
        stephen: stephensCard?.text,
        milan: milansCard?.text,
        newAgent: organization.newAgent,
      }).toStrictEqual({
        claire: "ClaireChases invoices.Every weekday at 07:30",
        stephen: "StephenStephen's job.",
        milan: "MilanMilan's job.Paused",
        newAgent: true,
      });
    });

    it("starts with setup alone and lets an admin see the organization's agents and return", async () => {
      await mounted(<Overview makes makesOwn managed={allShared} />);
      const links = [...document.querySelectorAll("main a")];
      expect({
        headings: [...document.querySelectorAll("h1")].map(
          (heading) => heading.textContent
        ),
        tabs: tabs(),
        actions: links.map((link) => link.textContent),
        notice: document.body.textContent?.includes(
          "Agents don't answer in chats or Teams yet."
        ),
      }).toStrictEqual({
        headings: ["Set up your first agent"],
        tabs: [],
        actions: [
          expect.stringContaining("Sort the inbox"),
          expect.stringContaining("Prepare meetings"),
          expect.stringContaining("Write the weekly report"),
          "New agent",
          "See your organization's agents",
        ],
        notice: true,
      });
      expect(links[3]?.getAttribute("href")).toBe("/agents/new");
      await press(links.at(-1));
      expect({
        title: document.querySelector("h1")?.textContent,
        tabs: tabs(),
        cards: cards().map(({ name }) => name),
      }).toStrictEqual({
        title: "Agents",
        tabs: [
          { name: "My agents", chosen: false },
          { name: "Organization, 3 agents", chosen: true },
        ],
        cards: ["Stephen", "Claire", "Milan"],
      });
      await press(tabNamed("My agents"));
      expect(document.querySelector("h1")?.textContent).toBe(
        "Set up your first agent"
      );
    });

    it("puts an admin's own agents under My agents, and none of the company's", async () => {
      const scribe = agentOf("agent-scribe", "Scribe", { ownerId: "user-me" });
      await mounted(<Overview makes managed={managed} own={[scribe]} />);
      const [scribesCard] = cards();
      expect({
        tabs: tabs(),
        cards: cards().map(({ name, to, chat }) => ({ name, to, chat })),
        scribe: scribesCard?.text,
      }).toStrictEqual({
        tabs: [
          { name: "My agents", chosen: true },
          { name: "Organization, 3 agents", chosen: false },
        ],
        cards: [{ name: "Scribe", to: "/agents/agent-scribe", chat: [] }],
        scribe: "ScribeScribe's job.",
      });
    });

    it("shows the same dismissible notice to readers and people who can make agents", async () => {
      const scribe = agentOf("agent-scribe", "Scribe", { ownerId: "user-me" });
      await mounted(
        <Overview makes={false} managed={undefined} own={[scribe]} />
      );
      const message = "Agents don't answer in chats or Teams yet.";
      expect(notice()).toBe(message);
      await remounted(
        <Overview makes={false} makesOwn managed={undefined} own={[scribe]} />
      );
      expect(notice()).toBe(message);
      await remounted(<Overview at="organization" makes managed={allShared} />);
      expect(notice()).toBe(message);
      await press(document.querySelector("button[aria-label='Dismiss']"));
      expect(notice()).toBeUndefined();
    });

    it("puts New agent first in each grid, enabled when allowed and disabled with a focus/hover tooltip when own agents are off, and nothing at the header's end", async () => {
      const scribe = agentOf("agent-scribe", "Scribe", { ownerId: "user-me" });
      await remounted(<Overview at="organization" makes managed={allShared} />);
      const organization = firstOf("Agents");
      expect(
        document.querySelector("a[href='/agents/new']")?.textContent
      ).toContain("Choose who can use the agent.");

      await remounted(
        <Overview at="mine" makes makesOwn managed={allShared} own={[scribe]} />
      );
      const mine = firstOf("Your agents");
      expect(
        document.querySelector("a[href='/agents/new']")?.textContent
      ).toContain("Choose who can use the agent.");

      const adminHistory = createMemoryHistory({ initialEntries: ["/agents"] });
      await remounted(
        <Overview
          at="mine"
          makes
          makesOwn={false}
          managed={allShared}
          own={[scribe]}
        />,
        adminHistory
      );
      const mineWithoutOwn = firstOf("Your agents");
      if (mineWithoutOwn.disabledButton === null) {
        throw new TypeError("Missing disabled New agent card for admin");
      }
      const adminReason = "Own agents are turned off.";
      await pressAndEnter(mineWithoutOwn.disabledButton);
      const adminStayedAt = adminHistory.location.pathname;
      const adminTip = await disabledTipState(mineWithoutOwn.disabledButton);

      await remounted(
        <Overview makes={false} makesOwn managed={undefined} own={[scribe]} />
      );
      const yours = firstOf("Your agents");
      expect(
        document.querySelector("a[href='/agents/new']")?.textContent
      ).toContain("Set it up just for you.");

      const memberHistory = createMemoryHistory({
        initialEntries: ["/agents"],
      });
      await remounted(
        <Overview
          makes={false}
          makesOwn={false}
          managed={undefined}
          own={[scribe]}
        />,
        memberHistory
      );
      const yoursWithoutOwn = firstOf("Your agents");
      if (yoursWithoutOwn.disabledButton === null) {
        throw new TypeError("Missing disabled New agent card for member");
      }
      const memberReason = "Own agents are turned off.";
      await pressAndEnter(yoursWithoutOwn.disabledButton);
      const memberStayedAt = memberHistory.location.pathname;
      const memberTip = await disabledTipState(yoursWithoutOwn.disabledButton);

      expect({
        organization: {
          first: organization.first,
          header: organization.header,
        },
        mine: { first: mine.first, header: mine.header },
        mineWithoutOwn: {
          first: mineWithoutOwn.first,
          header: mineWithoutOwn.header,
          stayedAt: adminStayedAt,
          tip: adminTip,
        },
        yours: { first: yours.first, header: yours.header },
        yoursWithoutOwn: {
          first: yoursWithoutOwn.first,
          header: yoursWithoutOwn.header,
          stayedAt: memberStayedAt,
          tip: memberTip,
        },
      }).toStrictEqual({
        organization: { first: "/agents/new", header: false },
        mine: { first: "/agents/new", header: false },
        mineWithoutOwn: {
          first: null,
          header: false,
          stayedAt: "/agents",
          tip: {
            attrs: {
              ariaDisabled: "true",
              dataDisabled: true,
              nativeDisabled: false,
              tabIndex: 0,
            },
            onFocus: {
              focused: true,
              tooltip: adminReason,
              description: adminReason,
            },
            afterBlur: undefined,
            onHover: { tooltip: adminReason, description: adminReason },
          },
        },
        yours: { first: "/agents/new", header: false },
        yoursWithoutOwn: {
          first: null,
          header: false,
          stayedAt: "/agents",
          tip: {
            attrs: {
              ariaDisabled: "true",
              dataDisabled: true,
              nativeDisabled: false,
              tabIndex: 0,
            },
            onFocus: {
              focused: true,
              tooltip: memberReason,
              description: memberReason,
            },
            afterBlur: undefined,
            onHover: { tooltip: memberReason, description: memberReason },
          },
        },
      });
    });

    it("summarises only enabled schedules and gives a missing job its own line", async () => {
      const shared = settingsOf({ who: "everyone" }, 1);
      await mounted(
        <Overview
          at="organization"
          makes
          managed={[
            {
              ...stephen,
              job: "",
              settings: shared,
              wakes: [
                failedWake,
                { ...wake, agentId: stephen.id, cron: "5 9 * * *" },
              ],
            },
            {
              ...claire,
              settings: shared,
              wakes: [wake, { ...wake, id: "wake-3", cron: "0 14 * * 2" }],
            },
            {
              ...milan,
              state: "on",
              settings: shared,
              wakes: [{ ...wake, agentId: milan.id, cron: "30 7 1 * *" }],
            },
          ]}
        />
      );
      expect(cards().map(({ text }) => text)).toStrictEqual([
        "StephenNo job written yetEvery day at 09:05",
        "ClaireChases invoices.2 schedules",
        "MilanMilan's job.1 schedule",
      ]);
    });

    it("describes a card by its job and the same exception a reader sees", async () => {
      await mounted(
        <Overview
          at="organization"
          makes
          managed={[
            {
              ...stephen,
              settings: settingsOf({ who: "everyone" }, 1),
              wakes: [],
            },
            {
              ...claire,
              settings: settingsOf(
                { who: "teams", teams: ["team-finance"] },
                3
              ),
              wakes: [{ ...wake, cron: "30 7 * * 5" }],
            },
            {
              ...milan,
              state: "on",
              settings: settingsOf({ who: "nobody" }, 0),
              wakes: [{ ...wake, agentId: milan.id }],
            },
          ]}
        />
      );
      const descriptions = [
        ...document.querySelectorAll(
          "ul[aria-label='Agents'] a[aria-describedby]"
        ),
      ].map((card) =>
        (card.getAttribute("aria-describedby") ?? "")
          .split(" ")
          .map((id) => document.querySelector(`#${id}`)?.textContent)
      );
      expect(descriptions).toStrictEqual([
        [stephen.job],
        [claire.job, "Every Friday"],
        [milan.job, "Not shared yet"],
      ]);
    });
  });

  describe("one agent's page", () => {
    it("says in words how its last run went, never core's code for it", async () => {
      await mounted(
        <AgentPage
          agent={claire}
          documents={[]}
          first={false}
          instructions={undefined}
          models={[]}
          people={[]}
          settings={managedOf(claire.id)?.settings ?? undefined}
          tab="schedule"
          teams={teams}
          userId="user-admin"
          wakes={[{ ...failedWake, agentId: claire.id }]}
        />
      );
      const said = document.body.textContent ?? "";
      expect({
        why: said.includes("no AI provider is connected"),
        code: said.includes("model.no_provider"),
      }).toStrictEqual({ why: true, code: false });
    });

    it("saves new instructions as the agent's instruction file, after the version it showed", async () => {
      const asked = await mounted(page(claire, "overview"));
      const box = document.querySelector("textarea");
      if (box === null) {
        throw new TypeError("No instructions box");
      }
      await act(async () => {
        const prototype = Reflect.getPrototypeOf(box) ?? {};
        Reflect.getOwnPropertyDescriptor(prototype, "value")?.set?.call(
          box,
          "Chase after 30 days."
        );
        box.dispatchEvent(new Event("input", { bubbles: true }));
        await Promise.resolve();
      });
      await press(buttonNamed("Save"));
      expect(asked).toStrictEqual([
        [
          "told",
          { scope: "agent", agentId: "agent-claire" },
          "Chase after 30 days.",
          3,
        ],
      ]);
    });

    it("deletes an agent only once the admin says so again, and offers no delete for the first agent", async () => {
      const asked = await mounted(page(claire, "overview"));
      await press(moreButton());
      await press(menuItem("Delete"));
      const before = [...asked];
      await press(buttonStarting("Delete for good"));
      act(() => {
        root?.unmount();
      });
      document.body.replaceChildren();
      await mounted(page(stephen, "overview"));
      expect({
        before,
        asked,
        firstOffers: await (async () => {
          await press(moreButton());
          return menuItem("Delete") !== undefined;
        })(),
      }).toStrictEqual({
        before: [],
        asked: [["deleted", "agent-claire"]],
        firstOffers: false,
      });
    });

    it("shows the first agent's Access dialog with a quiet one-line note", async () => {
      await mounted(page(stephen, "access"));
      const dialog = document.querySelector("[role='dialog']");
      expect(dialog?.querySelector("[role='note']")?.textContent).toBe(
        "Grasp uses these in every chat and Teams."
      );
    });

    it("says nothing of whom an agent answers where core didn't say it, never that it answers everyone", async () => {
      // As where core doesn't say it.
      const unread = managed.map((agent) => ({ ...agent, settings: null }));
      await mounted(
        <Overview
          at="organization"
          makes={false}
          makesOwn={false}
          managed={unread}
          own={[]}
        />
      );
      const [firstCard, clairesCard] = cards();
      const onCards = { first: firstCard?.text, claire: clairesCard?.text };
      act(() => {
        root?.unmount();
      });
      document.body.replaceChildren();
      await mounted(
        <AgentPage
          agent={claire}
          documents={[]}
          first={false}
          instructions={undefined}
          models={[]}
          people={[]}
          settings={undefined}
          tab="access"
          teams={teams}
          userId="user-admin"
          wakes={[]}
        />
      );
      const panel = document.body;
      expect({
        ...onCards,
        access: panel?.textContent?.includes("Access isn't shown"),
        everyone: document.body.textContent?.includes("Everyone"),
      }).toStrictEqual({
        first: "StephenStephen's job.",
        claire: "ClaireChases invoices.Every weekday at 07:30",
        access: true,
        everyone: false,
      });
    });
  });
});
