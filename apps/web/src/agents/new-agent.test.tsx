// @vitest-environment happy-dom
import type { Agent, AgentInput } from "@grasp-os/shared/agents";
import type {
  ChatMessage,
  ChatQuestion,
  ChatSummary,
  ChatToolEvent,
  ChatUpdate,
} from "@grasp-os/shared/chat";
import type {
  ListedConnection,
  OfferedCatalog,
} from "@grasp-os/shared/connect";
import { roleErrors } from "@grasp-os/shared/roles";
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
import {
  afterEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";

import {
  activeChat,
  forgetActiveChats,
  setActiveChat,
} from "../chat/active-chat.ts";
import { preloadThread } from "../chat/chat-body.tsx";
import { GlobalChatProvider } from "../chat/global-chat.tsx";
import { typeInPrompt } from "../chat/test-typing.ts";
import { InFrame } from "../frame/in-frame.ts";
import { Route as NewAgentRoute } from "../routes/_shell.agents.new.tsx";
import { withSessionOn } from "../test-core.ts";
import { pickSetupConnectors } from "./new-agent-connectors.ts";
import { stageBeats } from "./stage-beats.ts";

// The New agent page on its own route, in Grasp's chat as the shell has it,
// with core faked at its RPC. These start from the ways the page can fail:
// a chat that starts without what was switched on, or with what was
// switched off again; words lost to a link or a page opened again; the
// person's own chat taken over; an agent shown made before core says so, or
// with a way to settings the person may not open.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

await Promise.all([
  NewAgentRoute.options.component?.preload?.(),
  preloadThread(),
]);

const hello =
  "Hi! I'm your new agent. Want to give me a name and tell me what you'd like me to handle?";

type Entry = OfferedCatalog["entries"][number];

const catalogEntry = (
  id: string,
  name: string,
  change: Partial<Entry> = {}
): Entry => ({
  source: "native",
  id,
  name,
  categories: ["Email and calendar"],
  group: "Email and calendar",
  auth: "managed",
  logo: null,
  toolCount: 5,
  offered: true,
  ...change,
});

const liveConnection = (
  id: string,
  provider: string,
  name: string,
  status: ListedConnection["status"] = "active"
): ListedConnection => ({
  id,
  source: "native",
  provider,
  name,
  scope: "shared",
  status,
  accountName: null,
  connectedBy: "user-anna",
  connectedByName: "Anna de Vries",
  ownerUserId: null,
  createdAt: "2026-11-01T09:00:00.000Z",
});

const scout: Agent = {
  id: "agent-scout",
  name: "Scout",
  job: "Watches the inbox.",
  face: "orb-ocean",
  model: null,
  modelRole: null,
  state: "on",
  ownerId: null,
  offeredAt: null,
  madeBy: "user-anna",
  changedBy: null,
  changedAt: null,
};

/** A call the chat's code made on its agent, as core tells the page. */
const setupCall = (
  id: number,
  method: string,
  outcome: ChatToolEvent["outcome"] = "ok"
): ChatToolEvent => ({
  id,
  callId: `call-${String(id)}`,
  method,
  target: outcome === "ok" ? { type: "agent", id: scout.id } : null,
  summary: {},
  outcome,
  reason: null,
  at: "2026-11-11T09:01:00.000Z",
});

const said = (text: string): ChatMessage => ({
  id: 1,
  role: "assistant",
  text,
  code: [],
  tools: [],
  end: "done",
  at: "2026-11-11T09:01:00.000Z",
});

const chatUpdate = (change: Partial<ChatUpdate>): ChatUpdate => ({
  messages: [],
  partial: null,
  running: false,
  stopped: null,
  cutOff: false,
  checking: false,
  waiting: null,
  ...change,
});

let root: Root | undefined;

const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

const press = async (element: Element | null | undefined): Promise<void> => {
  if (!(element instanceof HTMLElement)) {
    throw new TypeError("Nothing to press");
  }
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};

const named = (name: string) => (each: Element) =>
  each.textContent.trim() === name || each.getAttribute("aria-label") === name;

const button = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(named(name));

const link = (name: string): string | null | undefined =>
  [...document.querySelectorAll("a")].find(named(name))?.getAttribute("href");

const toolSwitch = (name: string): HTMLElement => {
  const found = document.querySelector<HTMLElement>(
    `[role='switch'][aria-label='${name}']`
  );
  if (found === null) {
    throw new TypeError(`No switch ${name}`);
  }
  return found;
};

const box = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>('[role="textbox"]');
  if (found === null) {
    throw new TypeError("No box to write in");
  }
  return found;
};

const send = async () => {
  await act(async () => {
    box().closest("form")?.requestSubmit();
    await Promise.resolve();
  });
  await settled();
};

const heading = () => document.querySelector("h1")?.textContent;

const orb = () =>
  document.querySelector<HTMLElement>(
    "[data-slot='new-agent-head'] [data-slot='agent-orb']"
  );

/** The person asked their system for less motion, for this test. */
const reduceMotion = () => {
  const matchMedia = window.matchMedia.bind(window);
  const spy = vi.spyOn(window, "matchMedia").mockImplementation((query) => {
    const list = matchMedia(query);
    if (query.includes("prefers-reduced-motion: reduce")) {
      Object.defineProperty(list, "matches", { value: true });
    }
    return list;
  });
  onTestFinished(() => {
    spy.mockRestore();
  });
};

/** Lets `ms` of fake time pass. */
const pass = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

/** New agent open at `path`, with core as `given`; its beats pass at once unless `moves`. */
const open = async ({
  path = "/agents/new",
  role = "admin",
  models = ["openai/gpt-5"],
  catalog = async () =>
    await Promise.resolve({
      entries: [
        catalogEntry("notion", "Notion"),
        catalogEntry("gmail", "Gmail"),
      ],
    }),
  agent = async () => await Promise.resolve(scout),
  madeAgentId = null,
  moves = false,
}: {
  path?: string;
  role?: Identity["role"];
  models?: string[];
  catalog?: () => Promise<Pick<OfferedCatalog, "entries">>;
  agent?: () => Promise<Agent>;
  /** The agent its chat made before the page opened. */
  madeAgentId?: string | null;
  moves?: boolean;
} = {}) => {
  if (!moves) {
    reduceMotion();
  }
  const sent: { id: string; question: ChatQuestion }[] = [];
  const changes: [string, AgentInput][] = [];
  let receive: ((update: ChatUpdate) => void) | undefined;
  let made = madeAgentId;
  const session = {
    orgSettings: { ownAgents: async () => await Promise.resolve({ on: true }) },
    connections: {
      catalog,
      list: async () =>
        await Promise.resolve([liveConnection("c-1", "gmail", "Gmail")]),
      agent,
      changeAgent: async (id: string, input: AgentInput) => {
        await Promise.resolve();
        changes.push([id, input]);
      },
    },
    chats: {
      offered: async () => await Promise.resolve({ models, efforts: {} }),
      send: async (id: string, question: ChatQuestion) => {
        await Promise.resolve();
        sent.push({ id, question });
      },
      watch: async (
        _id: string,
        _after: number | null,
        onUpdate: (update: ChatUpdate) => void
      ) => {
        receive = onUpdate;
        return await Promise.withResolvers<never>().promise;
      },
      summary: async (id: string): Promise<ChatSummary> =>
        await Promise.resolve({
          id,
          title: "New agent",
          createdAt: "2026-11-11T09:00:00.000Z",
          lastAt: "2026-11-11T09:00:00.000Z",
          running: false,
          waiting: false,
          unread: false,
          make: { kind: "agent", toolClasses: [] },
          madeAgentId: made,
          archived: false,
          about: null,
          planMode: false,
        }),
    },
  };
  const top = createRootRoute({ component: Outlet });
  const shell = createRoute({
    id: "_shell",
    getParentRoute: () => top,
    beforeLoad: () => ({
      identity: { role, userId: "user-anna", name: "Anna" },
    }),
    component: () => (
      <SidebarProvider>
        <GlobalChatProvider>
          <InFrame value>
            <Outlet />
          </InFrame>
        </GlobalChatProvider>
      </SidebarProvider>
    ),
  });
  const location = { path: "/agents/new", getParentRoute: () => shell };
  // SAFETY: the path and parent the generated route tree gives this route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const place = location as never;
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([NewAgentRoute.update(place)]),
    ]),
    context: { core: { withSession: withSessionOn(session) } },
    history: createMemoryHistory({ initialEntries: [path] }),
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
  await settled();
  return {
    router,
    sent,
    changes,
    update: async (change: Partial<ChatUpdate>) => {
      // Core keeps which agent it is before it tells of the call.
      made =
        change.tools?.findLast(({ outcome }) => outcome === "ok")?.target?.id ??
        made;
      act(() => {
        receive?.(chatUpdate(change));
      });
      await settled();
    },
  };
};

/** The label over the chat's box, and whether it leads anywhere or can be taken away. */
const label = () => {
  const badge = document.querySelector<HTMLElement>('[data-slot="badge"]');
  return {
    says: badge?.textContent.trim(),
    goes: badge?.getAttribute("href") ?? null,
    removable: badge?.querySelector("button") instanceof HTMLElement,
  };
};

describe("New agent", () => {
  afterEach(async () => {
    vi.useRealTimers();
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    forgetActiveChats();
    localStorage.clear();
    sessionStorage.clear();
    await settled();
  });

  it("prioritizes healthy connected connectors before offered ones, keeps mixed active+needs_reauth connected, and excludes needs_reauth-only", () => {
    const entries = [
      catalogEntry("notion", "Notion"),
      catalogEntry("gmail", "Gmail"),
      catalogEntry("slack", "Slack"),
      catalogEntry("linear", "Linear"),
      catalogEntry("custom", "Custom App", { offered: false }),
      catalogEntry("hubspot", "HubSpot"),
      catalogEntry("github", "GitHub"),
    ];
    const connections = [
      liveConnection("c-1", "slack", "Slack", "active"),
      liveConnection("c-2", "slack", "Slack", "needs_reauth"),
      liveConnection("c-3", "hubspot", "HubSpot", "needs_reauth"),
    ];
    const picked = pickSetupConnectors(entries, connections);
    expect(
      picked.map(({ id, connected }) => ({ id, connected }))
    ).toStrictEqual([
      { id: "slack", connected: true },
      { id: "gmail", connected: false },
      { id: "notion", connected: false },
      { id: "linear", connected: false },
      { id: "hubspot", connected: false },
    ]);
  });

  it("says over the chat's box which agent it sets up, in a label that leads nowhere and nothing takes away", async () => {
    const { update } = await open({ path: "/agents/new?chat=chat-1" });
    const before = label();
    await update({ tools: [setupCall(1, "agentSetup.create")] });

    expect({ before, made: label() }).toStrictEqual({
      before: { says: "New agent", goes: null, removable: false },
      made: { says: "Scout", goes: null, removable: false },
    });
  });

  it("goes from meeting the agent to its connections to its chat, which starts with what was switched on", async () => {
    setActiveChat("personal", "chat");
    const { sent, router } = await open();
    const meet = {
      heading: heading(),
      fields: document.querySelector("input"),
    };
    await press(button("Continue"));
    const tools = {
      heading: heading(),
      focused: document.activeElement === document.querySelector("h1"),
      orbiting: [
        ...document.querySelectorAll<HTMLElement>(
          "[data-slot='connector-halo-badge']"
        ),
      ].map((each) => each.dataset.connector),
    };
    await press(toolSwitch("Read their own"));
    await press(toolSwitch("Reach others"));
    await press(toolSwitch("Reach others"));
    await press(button("Continue"));
    const chat = {
      heading: heading(),
      hello: document.body.textContent.includes(hello),
      focused: document.activeElement === box(),
      sent: sent.length,
    };
    act(() => {
      typeInPrompt(box(), "Call yourself Scout and check my inbox.");
    });
    await send();
    expect({
      meet,
      tools,
      chat,
      text: sent[0]?.question.text,
      make: sent[0]?.question.start?.make,
      href: router.state.location.href,
      personal: activeChat("chat"),
      // What was said first stays over the conversation.
      hello: document.body.textContent.includes(hello),
    }).toStrictEqual({
      meet: { heading: "Meet your agent", fields: null },
      tools: {
        heading: "Let your agent stay ahead",
        focused: true,
        orbiting: ["gmail", "notion"],
      },
      chat: { heading: "New agent", hello: true, focused: true, sent: 0 },
      text: "Call yourself Scout and check my inbox.",
      make: { kind: "agent", toolClasses: ["read-own"] },
      href: `/agents/new?chat=${String(sent[0]?.id)}`,
      personal: "personal",
      hello: true,
    });
  });

  it("continues without tools with nothing switched on, and goes back only until the chat began", async () => {
    const { sent } = await open();
    await press(button("Continue"));
    await press(toolSwitch("Read their own"));
    await press(button("Continue"));
    await press(button("Back"));
    const kept = toolSwitch("Read their own").getAttribute("aria-checked");
    await press(button("Continue without tools"));
    await press(button("Sort the inbox"));
    expect({
      kept,
      make: sent[0]?.question.start?.make,
      back: button("Back"),
      close: link("Close"),
    }).toStrictEqual({
      kept: "true",
      make: { kind: "agent", toolClasses: [] },
      back: undefined,
      close: "/agents",
    });
  });

  it("offers three things to start from, and a press says it to the agent", async () => {
    const { sent } = await open();
    await press(button("Continue"));
    await press(button("Continue"));
    const ideas = [...document.querySelectorAll("fieldset")].find(
      (each) =>
        each.querySelector("legend")?.textContent === "Start from an idea"
    );
    const starters = [...(ideas?.querySelectorAll("button") ?? [])].map(
      (each) => each.textContent.trim()
    );
    await press(button("Prepare meetings"));
    expect({
      starters,
      sent: sent.map(({ question }) => question.text),
      after: button("Prepare meetings"),
    }).toStrictEqual({
      starters: [
        "Sort the inbox",
        "Prepare meetings",
        "Write the weekly report",
      ],
      sent: [
        "Before each meeting, tell me who is coming and what is still open.",
      ],
      after: undefined,
    });
  });

  it("goes straight to the chat from a template, its words in the box to finish and send", async () => {
    const { sent, router } = await open({
      path: "/agents/new?template=invoices",
    });
    expect({
      heading: heading(),
      box: box().textContent,
      sent: sent.length,
      href: router.state.location.href,
      back: button("Back"),
    }).toStrictEqual({
      heading: "New agent",
      box: "Find invoices that are overdue, and draft a friendly reminder for each one for me to check.",
      sent: 0,
      href: "/agents/new",
      back: undefined,
    });
  });

  it("offers nothing to press and fills no box without an AI provider", async () => {
    const { sent } = await open({
      path: "/agents/new?template=invoices",
      models: [],
    });
    const starter = button("Sort the inbox");
    await press(starter);
    expect({
      disabled: starter?.getAttribute("aria-disabled"),
      off: document.querySelector('[data-slot="no-provider-box"]')?.textContent,
      filled: document.body.textContent.includes("friendly reminder"),
      sent,
    }).toStrictEqual({
      disabled: "true",
      off: "Off until an AI provider is connected",
      filled: false,
      sent: [],
    });
  });

  it("shows the agent once the chat made it: its name and colours on the same Orb, and the way to its settings", async () => {
    let now = scout;
    const { update } = await open({
      path: "/agents/new?chat=existing",
      agent: async () => await Promise.resolve(now),
    });
    const living = orb();
    await update({
      running: true,
      tools: [setupCall(1, "agentSetup.create", "refused")],
    });
    const before = {
      heading: heading(),
      settings: link("Settings"),
      look: button("Change name and look"),
      state: living?.dataset.state,
    };
    await update({
      messages: [said("I'm Scout.")],
      tools: [setupCall(2, "agentSetup.create")],
    });
    const made = {
      heading: heading(),
      palette: orb()?.dataset.palette,
      state: orb()?.dataset.state,
      settings: link("Settings"),
    };
    now = { ...scout, name: "Ranger", face: "orb-ember" };
    await update({ tools: [setupCall(3, "agentSetup.update")] });
    expect({
      before,
      made,
      changed: { heading: heading(), palette: orb()?.dataset.palette },
      sameOrb: orb() === living,
    }).toStrictEqual({
      before: {
        heading: "New agent",
        settings: undefined,
        look: undefined,
        state: "think",
      },
      made: {
        heading: "Scout",
        palette: "ocean",
        state: "complete",
        settings: "/agents/agent-scout",
      },
      changed: { heading: "Ranger", palette: "ember" },
      sameOrb: true,
    });
  });

  it("changes the made agent's look from its Orb, the rest of it as it was", async () => {
    let now = scout;
    const { update, changes } = await open({
      path: "/agents/new?chat=existing",
      agent: async () => await Promise.resolve(now),
    });
    await update({ tools: [setupCall(1, "agentSetup.create")] });
    await press(button("Change name and look"));
    now = { ...scout, face: "orb-ember" };
    await press(button("Ember"));
    const { name, job, model, modelRole } = scout;
    expect({ changes, palette: orb()?.dataset.palette }).toStrictEqual({
      changes: [[scout.id, { name, job, model, modelRole, face: "orb-ember" }]],
      palette: "ember",
    });
  });

  it("gives no way to the settings of an agent the person may not open", async () => {
    const { update } = await open({
      path: "/agents/new?chat=existing",
      agent: async () => {
        await Promise.resolve();
        throw roleErrors.create("role.forbidden");
      },
    });
    await update({ tools: [setupCall(1, "agentSetup.create")] });
    expect({
      settings: link("Settings"),
      look: button("Change name and look"),
      heading: heading(),
    }).toStrictEqual({
      settings: undefined,
      look: undefined,
      heading: "New agent",
    });
  });

  it("comes back to the chat in the address, with nothing to start from, and leaves the person's own chat alone", async () => {
    setActiveChat("personal", "chat");
    const { sent } = await open({ path: "/agents/new?chat=existing" });
    const during = { open: activeChat(), personal: activeChat("chat") };
    expect({
      during,
      starters: button("Sort the inbox"),
      back: button("Back"),
      sent,
    }).toStrictEqual({
      during: { open: "existing", personal: "personal" },
      starters: undefined,
      back: undefined,
      sent: [],
    });
  });

  it("shows a person their connected apps and the way to connect more, and no switches", async () => {
    const { sent } = await open({ role: "user" });
    await press(button("Continue"));
    const tools = {
      switches: document.querySelectorAll("[role='switch']").length,
      apps: [
        ...document.querySelectorAll("[aria-label='Your connections'] li"),
      ].map((each) => [
        each.textContent.includes("Connected"),
        each.querySelector("a")?.getAttribute("aria-label"),
      ]),
    };
    await press(button("Continue"));
    await press(button("Sort the inbox"));
    expect({ tools, make: sent[0]?.question.start?.make }).toStrictEqual({
      tools: {
        switches: 0,
        apps: [
          [true, undefined],
          [false, "Connect Notion"],
        ],
      },
      make: { kind: "agent", toolClasses: [] },
    });
  });

  it("opens all the same when the catalogue can't be read", async () => {
    await open({
      catalog: async () => {
        await Promise.resolve();
        throw new Error("Catalog temporarily unavailable");
      },
    });
    await press(button("Continue"));
    expect(
      [
        ...document.querySelectorAll<HTMLElement>(
          "[data-slot='connector-halo-badge']"
        ),
      ].map((each) => each.dataset.connector)
    ).toStrictEqual(["gmail"]);
  });

  it("keeps one Orb from step to step, and has the next step there within one beat", async () => {
    await open({ moves: true });
    const living = orb();
    vi.useFakeTimers();
    const beats: (string | undefined)[] = [];
    for (let steps = 0; steps < 2; steps += 1) {
      act(() => {
        button("Continue")?.click();
      });
      beats.push(heading());
      pass(stageBeats.leave);
      beats.push(heading());
    }
    expect({
      beats,
      hello: document.body.textContent.includes(hello),
      starter: button("Sort the inbox") !== undefined,
      sameOrb: orb() === living,
    }).toStrictEqual({
      beats: [
        "Meet your agent",
        "Let your agent stay ahead",
        "Let your agent stay ahead",
        "New agent",
      ],
      hello: true,
      starter: true,
      sameOrb: true,
    });
  });

  it("shows the agent of a chat come back to, however long ago it made it", async () => {
    await open({ path: "/agents/new?chat=existing", madeAgentId: scout.id });
    expect({ heading: heading(), settings: link("Settings") }).toStrictEqual({
      heading: "Scout",
      settings: "/agents/agent-scout",
    });
  });
});
