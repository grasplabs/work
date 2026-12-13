// @vitest-environment happy-dom

import { agentErrors } from "@grasp-os/shared/agent";
import type { AppOverview, Blueprint } from "@grasp-os/shared/apps";
import { defaultLook } from "@grasp-os/shared/backdrop";
import type { BackdropLook } from "@grasp-os/shared/backdrop";
import type {
  ChatFile,
  ChatListUpdate,
  ChatMake,
  ChatPlanKind,
  ChatQuestion,
} from "@grasp-os/shared/chat";
import { blueprintIdSchema } from "@grasp-os/shared/ids";
import type { ModelEfforts } from "@grasp-os/shared/models";
import type { Opportunity } from "@grasp-os/shared/opportunities";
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

import type { Repeat } from "../core-connection.ts";
import { CoreTimeoutError, timeoutMs } from "../core.ts";
import type { Loaded } from "../load-from-core.tsx";
import { examplesFor } from "../make/examples.ts";
import { liveBuild, loadAnewOnNavigation, runsEntry } from "../newer-build.ts";
import { droppedUnder, withSessionOn } from "../test-core.ts";
import { activeChat, forgetActiveChats } from "./active-chat.ts";
import { preloadThread } from "./chat-body.tsx";
import { ChatPage } from "./chat-page.tsx";
import { ChatStart } from "./chat-start.tsx";
import type { MakeIdeas } from "./chat-start.tsx";
import { startOf } from "./chat-starts.ts";
import { GlobalChatProvider } from "./global-chat.tsx";
import { typeInPrompt } from "./test-typing.ts";

// Chat's own page from Make something: ideas to start from in place of the
// questions (an App's blueprints, a workflow's starting sentences), each
// only filling the box, nothing made; from an opportunity an admin drafts,
// the box starts with its brief, nothing asked until it is sent; the
// first question makes the chat with what to make, which the chat keeps;
// behind it all, the background the person chose in Appearance. Core is
// faked at its session.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The thread's code, which the chat's page a question opens draws, as the app
// loads it ahead: fetched while this file loads, before any hook or test runs,
// so none of the time one is given goes to it, however busy the machine is.
await preloadThread();

let root: Root | undefined;

const identity: Identity = {
  userId: "user-1",
  email: "user-1@acme.test",
  name: "user-1",
  role: "builder",
  teams: [],
  staff: false,
  expiresAt: "2026-11-01T09:00:00.000Z",
};

const blueprint: Blueprint = {
  id: blueprintIdSchema.parse("blueprint-1"),
  name: "Service desk",
  description: "Every client question, until it's solved.",
  app: null,
  version: null,
  markedBy: null,
  markedAt: "2026-10-01T08:00:00.000Z",
  permissions: [],
};

const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 10);
    await promise;
  });
};

/** A team's routine as an admin reads it on Opportunities. */
const opportunity: Opportunity = {
  routine: "work-1",
  evidence: "drawing-1",
  name: "handling client requests",
  local: "klantverzoeken afhandelen",
  team: "team-1",
  steps: ["Read the request", "Look it up in Exact", "Send the quote"],
  casesPerWeek: 50,
  hoursPerWeek: 20.8,
  basis: "described",
  seen: null,
  differs: null,
  form: "workflow",
  covers: null,
  setup: ["Exact"],
  personApproves: [3],
  dismissed: false,
};

/**
 * Chat's page, from Make something `make` with `ideas`, against a fake
 * core, and the opportunity `from` whose brief the box starts with.
 */
const shown = async (
  make?: ChatMake & { kind: ChatPlanKind },
  ideas?: MakeIdeas,
  {
    from,
    archived = 1,
    overview = async () => await Promise.resolve([]),
    listed,
    models = Promise.resolve(["openai/gpt-5"]),
    modelsAgain = models,
    efforts = {},
    sends = [],
    creates = [],
    taking = Promise.resolve(true),
    otherBuildLive = false,
    look = defaultLook,
  }: {
    from?: Opportunity;
    archived?: number;
    overview?: () => Promise<AppOverview[]>;
    listed?: Promise<boolean>;
    /** What core says the models are, once it does. */
    models?: Promise<string[]>;
    /** What it says when the page asks again (Try again). */
    modelsAgain?: Promise<string[]>;
    /** The efforts each model that thinks takes, as core offers them. */
    efforts?: Record<string, ModelEfforts>;
    /** How each send goes, in turn, before they all go through: a failure throws. */
    sends?: (Error | undefined)[];
    /** How each making of a chat goes, in turn, before they all go through. */
    creates?: (Error | undefined)[];
    /** When core takes a question sent: at once by default. */
    taking?: Promise<boolean>;
    /**
     * Whether core said another build of Grasp than the page's is live,
     * which the page's next navigation loads anew for (newer-build.ts).
     */
    otherBuildLive?: boolean;
    /** The look the person's account holds. */
    look?: BackdropLook;
  } = {}
) => {
  const asked: string[] = [];
  /** The model and effort each question went with. */
  const askedWith: Pick<ChatQuestion, "model" | "effort">[] = [];
  /** Each file attached, by name, and the files each question named. */
  const attached: string[] = [];
  const named: string[][] = [];
  /** Whether the tab has lost its connection: every call fails before it goes. */
  let offline = false;
  /** The page names each new chat: by the order they were named here. */
  const names = new Map<string, string>();
  const nameOf = (chatId: string): string => {
    const name = names.get(chatId) ?? `chat-${names.size + 1}`;
    names.set(chatId, name);
    return name;
  };
  /** The key each start and send went with. */
  const keys: string[] = [];
  /** How many hold the connection checked now (`keepAlive`). */
  const kept = { alive: 0 };
  /** How core is reached now, as the tab's connection finds it. */
  const reached = { reach: "reachable", watchers: new Set<() => void>() };
  let modelReads = 0;
  const chats = {
    watchList: async (onUpdate: (update: ChatListUpdate) => void) => {
      await listed;
      onUpdate({ kind: "first", chats: [], archived, searchComplete: true });
      return await Promise.withResolvers<never>().promise;
    },
    offered: async () => {
      modelReads += 1;
      return {
        models: await (modelReads === 1 ? models : modelsAgain),
        efforts,
      };
    },
    list: async () => await Promise.resolve([]),
    // As core keeps a file: its own ID, its name, and the kind it told.
    attachFile: async (
      _chatId: string,
      file: { name: string; bytes: Uint8Array }
    ): Promise<ChatFile> => {
      attached.push(file.name);
      return await Promise.resolve({
        id: `file-${attached.length}`,
        name: file.name,
        type: "md",
        bytes: file.bytes.byteLength,
        createdAt: "2026-11-01T09:00:00.000Z",
      });
    },
    send: async (chatId: string, question: ChatQuestion) => {
      keys.push(`send ${question.key}`);
      askedWith.push({ model: question.model, effort: question.effort });
      named.push(question.files ?? []);
      const { start } = question;
      if (start !== undefined) {
        keys.push(`create ${start.key}`);
        const failure = creates.shift();
        if (failure !== undefined) {
          throw failure;
        }
        asked.push(
          `create ${start.title} ${JSON.stringify(start.make ?? null)}`
        );
      }
      const failure = sends.shift();
      if (failure !== undefined) {
        throw failure;
      }
      await taking;
      asked.push(
        `send ${nameOf(chatId)} ${question.text}${question.mentions === undefined ? "" : ` ${JSON.stringify(question.mentions)}`}`
      );
      await Promise.resolve();
    },
    watch: async () => await Promise.withResolvers<never>().promise,
    summary: async () => await Promise.withResolvers<never>().promise,
  };
  const core = {
    withSession: async <T,>(
      action: (session: {
        chats: typeof chats;
        backdrop: () => Promise<BackdropLook>;
      }) => Promise<T>,
      signal?: AbortSignal,
      repeat?: Repeat
    ): Promise<T> => {
      // No connection came in time: what the tab's connection says then.
      if (offline) {
        throw new CoreTimeoutError(timeoutMs);
      }
      return await withSessionOn({
        chats,
        backdrop: async () => await Promise.resolve(look),
        brain: {
          thinking: async () =>
            await Promise.resolve({ statements: ["A note"], teams: [] }),
        },
        connections: {
          catalog: async () =>
            await Promise.resolve({
              entries: [
                {
                  id: "google",
                  name: "Google Workspace",
                  source: "native",
                  suite: true,
                  offered: true,
                  categories: [],
                },
              ],
            }),
          list: async () =>
            await Promise.resolve([
              { scope: "shared", suite: true, status: "active" },
            ]),
        },
        apps: { overview },
      })(action, signal, repeat);
    },
    get reach() {
      return reached.reach;
    },
    watchReach: (changed: () => void) => {
      reached.watchers.add(changed);
      return () => {
        reached.watchers.delete(changed);
      };
    },
    keepAlive: () => {
      kept.alive += 1;
      return () => {
        kept.alive -= 1;
      };
    },
  };
  const rootRoute = createRootRoute({ component: Outlet });
  const shell = createRoute({
    getParentRoute: () => rootRoute,
    id: "_shell",
    beforeLoad: () => ({ identity }),
    component: () => (
      <SidebarProvider>
        <GlobalChatProvider>
          <Outlet />
        </GlobalChatProvider>
      </SidebarProvider>
    ),
  });
  const read: Loaded<MakeIdeas> | undefined =
    ideas === undefined ? undefined : { state: "ready", data: ideas };
  const page = createRoute({
    getParentRoute: () => shell,
    path: "/",
    component: () => (
      <ChatStart
        ideas={read}
        make={make}
        opportunity={
          from === undefined
            ? undefined
            : Promise.resolve({ state: "ready", data: from })
        }
        opportunityId={from === undefined ? undefined : "opportunity-1"}
      />
    ),
  });
  // The chat a question here starts opens on its own page at once.
  const chatPage = createRoute({
    getParentRoute: () => shell,
    path: "/chats/$chatId",
    component: () => (
      <ChatPage chatId={chatPage.useParams().chatId} title={undefined} />
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([shell.addChildren([page, chatPage])]),
    history: createMemoryHistory(),
    context: { core },
  });
  // Where the browser was sent to load a page anew, as Grasp's own router
  // does it (app-routes.tsx).
  const loadedAnew: string[] = [];
  if (otherBuildLive) {
    runsEntry("https://grasp.example/assets/index-B3xk9aQ1.js");
    liveBuild("index-Dk4m2Xq7.js");
    loadAnewOnNavigation(router.history);
    for (const way of ["assign", "replace"] as const) {
      vi.spyOn(window.location, way).mockImplementation((href) => {
        loadedAnew.push(String(href));
      });
    }
  }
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
  /** Core reached so, as the tab's connection finds it. */
  const reach = (now: "reachable" | "unreachable") => {
    reached.reach = now;
    for (const changed of reached.watchers) {
      changed();
    }
  };
  /** Where the tab is now. */
  const path = () => router.state.location.pathname;
  const goOffline = () => {
    offline = true;
  };
  /** How often the page asked core which models there are. */
  const modelsRead = () => modelReads;
  return {
    asked,
    askedWith,
    attached,
    named,
    loadedAnew,
    keys,
    reach,
    kept,
    nameOf,
    path,
    goOffline,
    modelsRead,
  };
};

const box = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>('[role="textbox"]');
  if (found === null) {
    throw new Error("No box to ask in");
  }
  return found;
};

/** The box's Send, or Stop. */
const submit = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>(
    '[data-slot="prompt-input-end"] button'
  );
  if (found === null) {
    throw new Error("No Send");
  }
  return found;
};

/** A button by its name. */
const buttonNamed = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) =>
      each.getAttribute("aria-label") === name || each.textContent === name
  );

/** What the lines under the box say. */
const notes = (): string[] =>
  [...document.querySelectorAll('[data-slot="prompt-input-note"]')].map(
    (each) => each.textContent
  );

/** Whether the tab is shown, as the page reads it. */
const showTab = (visible: boolean): void => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (visible ? "visible" : "hidden"),
  });
  document.dispatchEvent(new Event("visibilitychange"));
};

/** Each idea's press: its title, stretched over the tile. */
const tiles = (): HTMLButtonElement[] => [
  ...document.querySelectorAll<HTMLButtonElement>(
    '[aria-label="Ideas to start from"] button'
  ),
];

/** The ideas offered: each tile's title, and the line under it. */
const ideas = (): string[][] =>
  tiles().map((each) => [
    each.textContent,
    document.querySelector(`[id="${each.getAttribute("aria-describedby")}"]`)
      ?.textContent ?? "",
  ]);

/** Everything the browser keeps for the page, by key. */
const stored = (): Record<string, string | null> =>
  Object.fromEntries(
    Object.keys(localStorage).map((key) => [key, localStorage.getItem(key)])
  );

const starterTitles = () =>
  [...document.querySelectorAll('[aria-label="Ways to begin"] li')].map(
    (row) => row.textContent
  );

const starter = (name: string) =>
  [...document.querySelectorAll("button")].find(
    (button) => button.textContent === name
  );

const pick = async (title: string): Promise<void> => {
  const tile = tiles().find((each) => each.textContent === title);
  await act(async () => {
    tile?.click();
    await Promise.resolve();
  });
  await settled();
};

/** The one control for the model and how hard it thinks, by the name it is said by. */
const modelControl = (): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find((each) =>
    (each.getAttribute("aria-label") ?? "").startsWith("Model: ")
  );

const press = async (element: Element | null | undefined): Promise<void> => {
  await act(async () => {
    if (element instanceof HTMLElement) {
      element.click();
    }
    await Promise.resolve();
  });
};

/** The models in the open menu, each by what its row says, and whether it opens levels beside it. */
const modelRows = (): [string | null, boolean][] =>
  [
    ...document.querySelectorAll(
      '[data-slot="dropdown-menu-content"] > [role="group"] > [role="menuitemradio"], [data-slot="dropdown-menu-sub-trigger"]'
    ),
  ].map((each) => [each.textContent, each.hasAttribute("aria-haspopup")]);

/** A model's row in the open menu, by its short name at its start. */
const modelRow = (name: string): Element | undefined =>
  [
    ...document.querySelectorAll(
      '[role="menuitemradio"], [data-slot="dropdown-menu-sub-trigger"]'
    ),
  ].find((each) => each.textContent?.startsWith(name));

/** Clicks with a mouse, as a person picks a model that thinks by its row. */
const clickWithMouse = async (element: Element | undefined): Promise<void> => {
  await act(async () => {
    element?.dispatchEvent(
      new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })
    );
    await Promise.resolve();
  });
};

/** The levels in a model's open submenu: each its name, then what it means. */
const levelItems = (): Element[] =>
  [...document.querySelectorAll('[role="menuitemradio"]')].filter((each) =>
    ["Low", "Medium", "High", "Extra high", "Max"].some((level) =>
      each.textContent?.startsWith(level)
    )
  );

/** A level's name, without what it means under it. */
const levelName = (item: Element): string | null | undefined =>
  item.querySelector("span span span")?.textContent;

/** The box's microphone and its circle, in their order, by their names. */
const ink = (): string[] =>
  [
    ...document.querySelectorAll(
      '[data-slot="prompt-input-speech-button"], [data-slot="prompt-input-submit"]'
    ),
  ].map((each) => each.getAttribute("aria-label") ?? "");

/** The files in the box, by their buttons that take each off. */
const cards = (): string[] =>
  [...document.querySelectorAll("button")]
    .map((each) => each.getAttribute("aria-label") ?? "")
    .filter((name) => name.startsWith("Remove "));

/** Asks `question` from the box. */
const asks = async (question: string): Promise<void> => {
  await act(async () => {
    typeInPrompt(box(), question);
    await Promise.resolve();
  });
  await act(async () => {
    box().closest("form")?.requestSubmit();
    await Promise.resolve();
  });
};

// The box's words, each time all of them anew.
const write = async (words: string) => {
  await act(async () => {
    box().replaceChildren();
    typeInPrompt(box(), words);
    await Promise.resolve();
  });
};

describe("Chat's page from Make something", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    localStorage.clear();
    sessionStorage.clear();
    forgetActiveChats();
    vi.useRealTimers();
    vi.restoreAllMocks();
    // A page off the development server: none of its navigations loads
    // anew, whatever is live.
    runsEntry("https://grasp.example/src/main.tsx");
  });

  it("offers an App's blueprints, each filling the box with a sentence naming it, and makes nothing", async () => {
    const { asked } = await shown(
      { kind: "app" },
      { kind: "app", blueprints: [blueprint] }
    );
    const offered = ideas();

    await pick("Service desk");

    expect({ offered, box: box().textContent, asked }).toStrictEqual({
      offered: [["Service desk", "Every client question, until it's solved."]],
      box: "Make an App from the Service desk blueprint: Every client question, until it's solved.",
      asked: [],
    });
  });

  it("offers a workflow a few starting sentences from the business processes, filling the box", async () => {
    const { asked } = await shown(
      { kind: "workflow" },
      { kind: "workflow", examples: examplesFor(["r2r"]) }
    );
    const offered = ideas();

    await pick("Approve big invoices");
    expect(box().textContent).toBe(
      "Approve supplier invoices over €10,000 before they're paid."
    );
    await pick("Track the month-end close");

    expect({ offered, box: box().textContent, asked }).toStrictEqual({
      offered: [
        ["Track the month-end close", "Record-to-Report"],
        ["Approve big invoices", "Purchase-to-Pay"],
        ["Onboard a new hire", "Hire-to-Retire"],
      ],
      box: "Keep track of the month-end close: who does what, and remind people when they're late.",
      asked: [],
    });
  });

  it("keeps a saved Make draft, and an idea the person has edited", async () => {
    localStorage.setItem(
      "grasp.chat.draft.user-1.new.make.app",
      JSON.stringify({ text: "My service request", mentions: [] })
    );
    await shown({ kind: "app" }, { kind: "app", blueprints: [blueprint] });
    await pick("Service desk");
    expect(box().textContent).toBe("My service request");
    await write("   ");
    await pick("Service desk");
    expect(box().textContent).toContain(
      "Make an App from the Service desk blueprint"
    );
    await write("Make an App for the office");
    await pick("Service desk");
    expect(box().textContent).toBe("Make an App for the office");
  });

  it("starts an opportunity's box with the draft the person left of its brief, and leaves Make something's own draft alone", async () => {
    localStorage.setItem(
      "grasp.chat.draft.user-1.new.opportunity.opportunity-1",
      JSON.stringify({ text: "My own take on the brief", mentions: [] })
    );
    localStorage.setItem(
      "grasp.chat.draft.user-1.new.make.workflow",
      JSON.stringify({ text: "A workflow of my own", mentions: [] })
    );
    await shown({ kind: "workflow" }, undefined, { from: opportunity });
    await settled();

    expect({
      box: box().textContent,
      make: localStorage.getItem("grasp.chat.draft.user-1.new.make.workflow"),
    }).toStrictEqual({
      box: "My own take on the brief",
      make: JSON.stringify({ text: "A workflow of my own", mentions: [] }),
    });
  });

  it("starts the box with the brief of an opportunity an admin drafts, and asks nothing until it is sent", async () => {
    const { asked } = await shown({ kind: "workflow" }, undefined, {
      from: opportunity,
    });
    const before = [...asked];
    const brief = [
      "Draft a workflow for the opportunity “Handling client requests (klantverzoeken afhandelen)”.",
      "How the team does it today:",
      "1. Read the request",
      "2. Look it up in Exact",
      "3. Send the quote (a person approves this step)",
      "Cases a week: 50.",
      "Hours a week by hand: 20.8.",
      "Connect first: Exact.",
    ];

    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();

    expect({ before, asked }).toStrictEqual({
      before: [],
      // Make something's own chat, made to make a workflow and named
      // after the brief's first words, its first question the brief, a
      // paragraph a line.
      asked: [
        'create Draft a workflow for the opportunity “Handling client requests (klantverzoeken … {"kind":"workflow"}',
        `send chat-1 ${brief.join("\n")}`,
      ],
    });
  });

  it("starts the brief of an opportunity only seen in activity with the steps seen, the ones that copy data marked", async () => {
    const { asked } = await shown({ kind: "workflow" }, undefined, {
      from: {
        ...opportunity,
        name: "Exact invoices.read → Google Sheets rows.add",
        local: undefined,
        steps: [],
        casesPerWeek: null,
        hoursPerWeek: null,
        basis: "observed",
        seen: {
          steps: [
            {
              system: "Exact",
              step: "invoices.read",
              hoursAfter: null,
              copied: false,
            },
            {
              system: "Google Sheets",
              step: "rows.add",
              hoursAfter: 1,
              copied: true,
            },
          ],
          variants: [],
        },
        setup: [],
        personApproves: [],
      },
    });

    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();

    expect(asked.at(-1)).toBe(
      `send chat-1 ${[
        "Draft a workflow for the opportunity “Exact invoices.read → Google Sheets rows.add”.",
        "What five or more of the team were seen doing:",
        "1. Exact: invoices.read",
        "2. Google Sheets: rows.add (copied from another system)",
      ].join("\n")}`
    );
  });

  it("makes the chat with what to make, which it keeps, on the first question", async () => {
    const { asked, nameOf } = await shown({ kind: "app" });

    await act(async () => {
      typeInPrompt(box(), "Track the month-end close");
      await Promise.resolve();
    });
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();

    expect({ asked, open: nameOf(activeChat() ?? "") }).toStrictEqual({
      asked: [
        'create Track the month-end close {"kind":"app"}',
        "send chat-1 Track the month-end close",
      ],
      // The chat it made opens, over the page.
      open: "chat-1",
    });
  });

  it("without Make something, asks as ever: no ideas, a chat with nothing to make", async () => {
    const { asked } = await shown();

    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();

    expect({ ideas: ideas(), asked }).toStrictEqual({
      ideas: [],
      asked: [
        "create What waits on me today? null",
        "send chat-1 What waits on me today?",
      ],
    });
  });

  it("keeps the box off with no AI provider: Home's starters are disabled and write nothing", async () => {
    await shown(undefined, undefined, { models: Promise.resolve([]) });
    const before = stored();
    const starters = ["Catch me up", "Draft an email"].map(starter);
    await press(starters[0]);
    await press(starters[1]);

    expect({
      off: document.querySelector('[data-slot="no-provider-box"]')?.textContent,
      editor: document.querySelector('[role="textbox"]'),
      disabled: starters.map((each) => each?.disabled),
      kept: stored(),
    }).toStrictEqual({
      off: "Off until an AI provider is connected",
      editor: null,
      disabled: [true, true],
      kept: before,
    });
  });

  it("keeps the box off with no AI provider: Make's ideas are disabled, and an opportunity's brief is written into no draft", async () => {
    await shown(
      { kind: "workflow" },
      { kind: "workflow", examples: examplesFor(["r2r"]) },
      { from: opportunity, models: Promise.resolve([]) }
    );
    const before = stored();
    const [first, second, third] = tiles();
    await press(first);
    await press(second);
    await press(third);

    expect({
      off: document.querySelector('[data-slot="no-provider-box"]')?.textContent,
      disabled: tiles().map(
        (each) => each.getAttribute("aria-disabled") === "true"
      ),
      kept: stored(),
      brief: localStorage.getItem(
        "grasp.chat.draft.user-1.new.opportunity.opportunity-1"
      ),
    }).toStrictEqual({
      off: "Off until an AI provider is connected",
      disabled: [true, true, true],
      kept: before,
      brief: null,
    });
  });

  it("keeps first-chat prompts off and setup links available without an AI provider", async () => {
    await shown(undefined, undefined, {
      archived: 0,
      models: Promise.resolve([]),
    });
    const before = stored();
    const ways = document.querySelector('[aria-label="Ways to begin"]');
    const prompt = ways?.querySelector("button");
    await press(prompt);
    expect({
      disabled: prompt?.disabled,
      links: [...(ways?.querySelectorAll("a") ?? [])].map((link) =>
        link.getAttribute("href")
      ),
      kept: stored(),
    }).toStrictEqual({
      disabled: true,
      links: ["/connectors", "/apps/new"],
      kept: before,
    });
  });

  it("offers a first chat without sending or replacing an edited draft", async () => {
    const list = Promise.withResolvers<boolean>();
    const { asked } = await shown(undefined, undefined, {
      archived: 0,
      listed: list.promise,
    });
    expect({
      draft: box().textContent,
      suggestion: starter("Catch me up"),
    }).toStrictEqual({
      draft: "",
      suggestion: undefined,
    });
    await act(async () => {
      list.resolve(true);
      await list.promise;
    });
    await settled();
    const ways = document.querySelector('[aria-label="Ways to begin"]');
    expect(
      [...document.querySelectorAll('[aria-label="Ways to begin"] a')].map(
        (link) => link.getAttribute("href")
      )
    ).toStrictEqual(["/connectors", "/apps/new"]);
    const summary = ways?.querySelector("button");
    expect(starterTitles()).toStrictEqual([
      "What Grasp knows about us",
      "Connect your mail",
      "Build your first App",
    ]);
    await press(summary);
    expect(box().textContent).toBe(
      "Summarise what you know about our company, team by team, and where you still have questions."
    );
    await write("My own question");
    await press(summary);
    expect({ draft: box().textContent, asked }).toStrictEqual({
      draft: "My own question",
      asked: [],
    });
  });

  it("offers a workflow when a builder's Apps could not be read", async () => {
    await shown(undefined, undefined, {
      archived: 0,
      overview: async () => await Promise.reject(new Error("Apps unavailable")),
    });
    expect(
      [...document.querySelectorAll('[aria-label="Ways to begin"] a')].map(
        (link) => link.getAttribute("href")
      )
    ).toStrictEqual(["/connectors", "/?make=workflow"]);
  });

  it("asks a Home starter's whole question at once in a new chat, not what is typed in the box", async () => {
    const { asked, nameOf } = await shown();
    await write("What waits on me today?");
    expect(starterTitles()).toStrictEqual([
      "Catch me up",
      "Draft an email",
      "Build an App",
      "Automate a process",
    ]);
    await press(starter("Draft an email"));
    await settled();

    expect({ asked, open: nameOf(activeChat() ?? "") }).toStrictEqual({
      asked: [
        "create Help me draft an email. Ask me who it is for and what it should say. null",
        "send chat-1 Help me draft an email. Ask me who it is for and what it should say.",
      ],
      open: "chat-1",
    });
  });

  it("keeps what is typed for a new chat when the page is left or loaded again, and lets it go once sent", async () => {
    await shown();
    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    // Away and back: the page is made anew, as after a reload.
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    const { asked } = await shown();
    const back = box().textContent;
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();

    expect({
      back,
      asked,
      kept: Object.keys(localStorage).filter((key) =>
        key.startsWith("grasp.chat.draft.")
      ),
    }).toStrictEqual({
      back: "What waits on me today?",
      asked: [
        "create What waits on me today? null",
        "send chat-1 What waits on me today?",
      ],
      kept: [],
    });
  });

  it("says under the box that it reconnects once Grasp has been out of reach for two seconds, never for a blip", async () => {
    const { reach } = await shown();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const reconnecting = "Reconnecting to Grasp…";

    await act(async () => {
      reach("unreachable");
      await vi.advanceTimersByTimeAsync(1500);
      reach("reachable");
      await vi.advanceTimersByTimeAsync(1000);
    });
    const blip = notes();
    await act(async () => {
      reach("unreachable");
      await vi.advanceTimersByTimeAsync(2000);
    });
    const gone = notes();
    await act(async () => {
      reach("reachable");
      await Promise.resolve();
    });

    expect({ blip, gone, back: notes() }).toStrictEqual({
      blip: [],
      gone: [reconnecting],
      back: [],
    });
  });

  it("says nothing as a tab hidden for an hour without its connection is shown again and connects within two seconds, and says it reconnects once it takes longer", async () => {
    const { reach } = await shown();
    vi.useFakeTimers();
    onTestFinished(() => {
      showTab(true);
    });

    // Hidden, its connection gone: a hidden tab connects again only once
    // it is shown.
    await act(async () => {
      showTab(false);
      reach("unreachable");
      await vi.advanceTimersByTimeAsync(3_600_000);
    });
    await act(async () => {
      showTab(true);
      await vi.advanceTimersByTimeAsync(1500);
    });
    const shownAgain = notes();
    await act(async () => {
      reach("reachable");
      await vi.advanceTimersByTimeAsync(1000);
    });
    const back = notes();
    // Hidden again, and shown to a connection that takes longer.
    await act(async () => {
      showTab(false);
      reach("unreachable");
      await vi.advanceTimersByTimeAsync(3_600_000);
    });
    await act(async () => {
      showTab(true);
      await vi.advanceTimersByTimeAsync(2000);
    });

    expect({ shownAgain, back, slow: notes() }).toStrictEqual({
      shownAgain: [],
      back: [],
      slow: ["Reconnecting to Grasp…"],
    });
  });

  it("asks again on the next connection when the one a question went on broke, saying nothing, and core takes it once", async () => {
    const { asked, keys } = await shown(undefined, undefined, {
      // Let go of as dead (maybe wrongly) while it went.
      sends: [droppedUnder()],
    });

    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();

    expect({
      notes: notes(),
      sent: asked.filter((each) => each.startsWith("send ")),
      sameKey: new Set(keys.map((each) => each.split(" ")[1])).size,
    }).toStrictEqual({
      notes: [],
      sent: ["send chat-1 What waits on me today?"],
      sameKey: 1,
    });
  });

  it("keeps a question that couldn't reach Grasp, says so, and sends it again as the same question, which core takes once", async () => {
    const { asked, keys } = await shown(undefined, undefined, {
      // The socket broke on the way, and again on the next: its own words
      // are nobody's to read.
      // Before the chat is made, so the box stays.
      creates: [droppedUnder(), droppedUnder()],
    });

    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();
    const failed = { box: box().textContent, notes: notes() };
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();

    expect({
      failed,
      sent: asked.filter((each) => each.startsWith("send ")),
      sameKey: new Set(keys.map((each) => each.split(" ")[1])).size,
    }).toStrictEqual({
      failed: {
        box: "What waits on me today?",
        notes: [
          "Could not send. Your message is kept.",
          "Grasp can't be reached right now. Try again in a moment.",
        ],
      },
      // Each try made the chat again with the same key, which core
      // answers with the chat the first made, and sent it with the same.
      sent: ["send chat-1 What waits on me today?"],
      sameKey: 1,
    });
  });

  it("opens the chat a question starts, and puts the question back into its box, when it fails before any call goes", async () => {
    const { keys, path, goOffline } = await shown();
    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    goOffline();
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();

    expect({
      page: path().startsWith("/chats/"),
      box: box().textContent,
      notes: notes(),
      calls: keys,
    }).toStrictEqual({
      page: true,
      box: "What waits on me today?",
      notes: [
        "Could not send. Your message is kept.",
        "Grasp can't be reached right now. Try again in a moment.",
      ],
      calls: [],
    });
  });

  it("keeps a question and its files that failed before any call went, on a page another build of Grasp is live for: its chat opens in place, the question back in its box", async () => {
    const { keys, path, goOffline, loadedAnew } = await shown(
      undefined,
      undefined,
      { otherBuildLive: true }
    );
    const picker =
      document.querySelector<HTMLInputElement>('input[type="file"]');
    await act(async () => {
      if (picker !== null) {
        Object.defineProperty(picker, "files", {
          configurable: true,
          value: [
            new File(["# Plan\n\nShip it."], "plan.md", {
              type: "text/markdown",
            }),
          ],
        });
        picker.dispatchEvent(new Event("change", { bubbles: true }));
      }
      await Promise.resolve();
    });
    await act(async () => {
      typeInPrompt(box(), "What does the plan say?");
      await Promise.resolve();
    });
    goOffline();
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();

    expect({
      loadedAnew,
      page: path().startsWith("/chats/"),
      box: box().textContent,
      files: cards(),
      notes: notes(),
      calls: keys,
    }).toStrictEqual({
      loadedAnew: [],
      page: true,
      box: "What does the plan say?",
      files: ["Remove plan.md"],
      notes: [
        "Could not send. Your message is kept.",
        "Grasp can't be reached right now. Try again in a moment.",
      ],
      calls: [],
    });
  });

  it("lets go of a chat whose start core refused for good, and keeps one refused for now to start again", async () => {
    const { path } = await shown(undefined, undefined, {
      creates: [
        agentErrors.create("agent.busy"),
        agentErrors.create("agent.chat_not_found"),
      ],
    });
    const ask = async (): Promise<string> => {
      await act(async () => {
        box().replaceChildren();
        typeInPrompt(box(), "What waits on me today?");
        await Promise.resolve();
      });
      await act(async () => {
        box().closest("form")?.requestSubmit();
        await Promise.resolve();
      });
      await settled();
      return path().slice("/chats/".length);
    };
    const forNow = await ask();
    const kept = startOf(forNow) !== undefined;
    const forGood = await ask();

    expect({
      same: forGood === forNow,
      kept,
      after: startOf(forGood),
    }).toStrictEqual({ same: true, kept: true, after: undefined });
  });

  it("sends a question that failed as a new one once its words were changed, even back to the same words", async () => {
    const { keys } = await shown(undefined, undefined, {
      creates: [droppedUnder(), droppedUnder()],
    });
    const ask = async (words: string) => {
      await write(words);
      await act(async () => {
        box().closest("form")?.requestSubmit();
        await Promise.resolve();
      });
      await settled();
    };

    await ask("Yes");
    await write("Yes, go on");
    await ask("Yes");

    const sent = keys.filter((each) => each.startsWith("send "));
    // Two tries of the first, one of the second, in the chat the first
    // started.
    expect(new Set(sent).size).toBe(2);
  });

  it("opens the chat a question starts on its own page at once, the question in it, with no call to make the chat before it", async () => {
    const taken = Promise.withResolvers<boolean>();
    const { asked, keys, path } = await shown(undefined, undefined, {
      taking: taken.promise,
    });
    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    // Core hasn't taken it yet: the chat's page shows it already.
    await settled();
    const meanwhile = {
      page: path().startsWith("/chats/"),
      shown: document.body.textContent.includes("What waits on me today?"),
      calls: [...keys],
    };
    await act(async () => {
      taken.resolve(true);
      await taken.promise;
    });
    await settled();

    expect({ meanwhile, asked }).toStrictEqual({
      meanwhile: {
        page: true,
        shown: true,
        // One call: the question, with the chat it starts.
        calls: [
          expect.stringMatching(/^send /u),
          expect.stringMatching(/^create /u),
        ],
      },
      asked: [
        "create What waits on me today? null",
        "send chat-1 What waits on me today?",
      ],
    });
  });

  it("keeps the connection checked while a question is on its way, after Chat's start went as its chat opened", async () => {
    const taken = Promise.withResolvers<boolean>();
    const { kept, path } = await shown(undefined, undefined, {
      taking: taken.promise,
    });
    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();
    // The chat's page opened: Chat's start, and its box, are gone.
    const meanwhile = {
      startGone: path().startsWith("/chats/"),
      alive: kept.alive,
    };
    await act(async () => {
      taken.resolve(true);
      await taken.promise;
    });
    await settled();

    expect({ meanwhile, after: kept.alive }).toStrictEqual({
      meanwhile: { startGone: true, alive: 1 },
      after: 0,
    });
  });

  it("sends a question asked before core has said which models there are once it has, with no second press", async () => {
    const models = Promise.withResolvers<string[]>();
    const { asked } = await shown(undefined, undefined, {
      models: models.promise,
    });

    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();
    const before = [...asked];
    await act(async () => {
      models.resolve(["openai/gpt-5"]);
      await models.promise;
    });
    await settled();

    expect({ before, asked }).toStrictEqual({
      before: [],
      asked: [
        "create What waits on me today? null",
        "send chat-1 What waits on me today?",
      ],
    });
  });

  it("lets a question held for the models go unsent once core can't say which there are, says why, and keeps its words", async () => {
    const models = Promise.withResolvers<string[]>();
    const { asked } = await shown(undefined, undefined, {
      models: models.promise,
    });

    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();
    const working = submit().getAttribute("aria-busy");
    // Core out of reach, as the chat says it.
    const reason = "Grasp can't be reached right now. Try again in a moment.";
    await act(async () => {
      models.reject(new Error("The models can't be read"));
      await models.promise.catch(() => {});
    });
    await settled();

    expect({
      working,
      asked,
      box: box().textContent,
      busy: submit().getAttribute("aria-busy"),
      // Under the box, and on the page with the way to read them again.
      notes: notes(),
      page: document.body.textContent.split(reason).length - 1,
      retry: buttonNamed("Try again") !== undefined,
    }).toStrictEqual({
      working: "true",
      asked: [],
      box: "What waits on me today?",
      busy: null,
      notes: ["Could not send. Your message is kept.", reason],
      page: 2,
      retry: true,
    });
  });

  it("takes away why a held question didn't go once Try again reads the models", async () => {
    const models = Promise.withResolvers<string[]>();
    const { modelsRead } = await shown(undefined, undefined, {
      models: models.promise,
      modelsAgain: Promise.resolve(["openai/gpt-5"]),
    });
    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await act(async () => {
      models.reject(new Error("The models can't be read"));
      await models.promise.catch(() => {});
    });
    await settled();
    const before = { notes: notes().length, reads: modelsRead() };

    await act(async () => {
      buttonNamed("Try again")?.click();
      await Promise.resolve();
    });
    await settled();

    expect({
      before,
      notes: notes(),
      box: box().textContent,
      reads: modelsRead(),
    }).toStrictEqual({
      // One read of the models and their efforts as the page loads, and
      // one more on Try again.
      before: { notes: 2, reads: 1 },
      notes: [],
      box: "What waits on me today?",
      reads: 2,
    });
  });

  it("asks with the model and how hard it thinks picked in one menu, a model that thinks opening its levels beside its row, and with them again once the page is loaded anew", async () => {
    const offer = {
      models: Promise.resolve(["mistral/mistral-large", "anthropic/claude"]),
      efforts: {
        "anthropic/claude": {
          levels: ["low", "medium", "high", "max"],
          default: "medium",
        },
      } satisfies Record<string, ModelEfforts>,
    };
    const first = await shown(undefined, undefined, offer);
    const atFirst = modelControl()?.getAttribute("aria-label");
    const trigger = modelControl()?.textContent;
    await press(modelControl());
    const rows = modelRows();
    // Enter on Claude's row, as a tap or hovering it does, opens its levels.
    await press(modelRow("Claude"));
    const levels = levelItems();
    await press(levels.find((each) => levelName(each) === "Max"));
    const closedOnLevel = modelRow("Claude") === undefined;
    const chosen = modelControl()?.getAttribute("aria-label");
    await press(modelControl());
    const rowsOnceChosen = modelRows();
    const levelsOfChosen = await (async () => {
      await press(modelRow("Claude"));
      return levelItems().map((each) => [
        levelName(each),
        each.getAttribute("aria-checked"),
      ]);
    })();
    await press(modelControl());
    await asks("Think hard.");
    // Loaded anew: the choice is the person's in this browser.
    act(() => {
      root?.unmount();
    });
    document.body.replaceChildren();
    const again = await shown(undefined, undefined, offer);
    const reloaded = modelControl()?.getAttribute("aria-label");
    await asks("And again.");
    // Back to the model that doesn't think, then Claude by a click on its
    // row: picked in one click, at its own default.
    await press(modelControl());
    await press(modelRow("Mistral Large"));
    await press(modelControl());
    await clickWithMouse(modelRow("Claude"));
    const closedOnClick = modelRow("Claude") === undefined;
    const clicked = modelControl()?.getAttribute("aria-label");

    expect({
      atFirst,
      trigger,
      rows,
      levels: levels.map((each) => [levelName(each), each.textContent]),
      closedOnLevel,
      chosen,
      rowsOnceChosen,
      levelsOfChosen,
      sent: first.askedWith,
      reloaded,
      sentAgain: again.askedWith,
      closedOnClick,
      clicked,
    }).toStrictEqual({
      // The default model doesn't think: the control names it alone, by
      // its short name.
      atFirst: "Model: Mistral Large. Change model",
      trigger: "Mistral Large",
      // Only the model that thinks opens levels; no row says one until it
      // is the chosen model.
      rows: [
        ["Mistral Large", false],
        ["Claude", true],
      ],
      // Each level says what it means under its name.
      levels: [
        ["Low", "LowQuickest answer"],
        ["Medium", "MediumBalanced for most work"],
        ["High", "HighThinks it through first"],
        ["Max", "MaxMost thorough, slowest"],
      ],
      // A level picks its model at that level, and closes the menu.
      closedOnLevel: true,
      chosen: "Model: Claude, thinking max. Change model or thinking",
      // The chosen model says its level at its row's end.
      rowsOnceChosen: [
        ["Mistral Large", false],
        ["ClaudeMax", true],
      ],
      levelsOfChosen: [
        ["Low", "false"],
        ["Medium", "false"],
        ["High", "false"],
        ["Max", "true"],
      ],
      sent: [{ model: "anthropic/claude", effort: "max" }],
      reloaded: "Model: Claude, thinking max. Change model or thinking",
      sentAgain: [{ model: "anthropic/claude", effort: "max" }],
      closedOnClick: true,
      clicked: "Model: Claude, thinking medium. Change model or thinking",
    });
  });

  it("has the microphone before Send in every state, Send quiet until something is typed, and no Dictate in the + menu", async () => {
    // A browser with a microphone to dictate with.
    Object.defineProperty(navigator, "mediaDevices", {
      configurable: true,
      value: new EventTarget(),
    });
    try {
      await shown();
      const empty = ink();
      await press(buttonNamed("Add"));
      // Each item by its words, without the keys some show after them.
      const menu = [...document.querySelectorAll('[role="menuitem"]')].map(
        (each) => each.textContent?.replace(/\u2066.*\u2069$/u, "")
      );
      const quiet = document
        .querySelector('[data-slot="prompt-input-submit"]')
        ?.getAttribute("aria-disabled");
      await write("Summarise the week");
      const typed = ink();

      expect({ empty, quiet, menu, typed }).toStrictEqual({
        empty: ["Dictate", "Send"],
        // Nothing to send: out of use as it says, never dimmed.
        quiet: "true",
        menu: ["Add files or photos", "Mention an App, workflow or person"],
        typed: ["Dictate", "Send"],
      });
    } finally {
      Reflect.deleteProperty(navigator, "mediaDevices");
    }
  });

  it("attaches the files picked for a question, takes one off, and sends the question with the other alone, the box then empty of files", async () => {
    const { asked, attached, named } = await shown();
    const picker =
      document.querySelector<HTMLInputElement>('input[type="file"]');
    // Picked with the box's own file input, as a person picks them.
    await act(async () => {
      if (picker !== null) {
        Object.defineProperty(picker, "files", {
          configurable: true,
          value: [
            new File(["# Plan\n\nShip it."], "plan.md", {
              type: "text/markdown",
            }),
            new File(["Notes"], "notes.txt", { type: "text/plain" }),
          ],
        });
        picker.dispatchEvent(new Event("change", { bubbles: true }));
      }
      await Promise.resolve();
    });
    const picked = cards();
    // Both in the tray over the box, on one list that scrolls sideways.
    const tray = [
      ...document.querySelectorAll(
        '[data-slot="prompt-input-tray"] [data-slot="attachment-group"]'
      ),
    ].map((list) => list.querySelectorAll('[data-slot="attachment"]').length);
    await press(buttonNamed("Remove notes.txt"));
    const left = cards();
    await asks("What does the plan say?");

    expect({
      picked,
      tray,
      left,
      attached,
      named,
      asked,
      after: cards(),
    }).toStrictEqual({
      picked: ["Remove plan.md", "Remove notes.txt"],
      tray: [2],
      left: ["Remove plan.md"],
      attached: ["plan.md"],
      named: [["file-1"]],
      asked: [
        "create What does the plan say? null",
        "send chat-1 What does the plan say?",
      ],
      after: [],
    });
  });

  it.each(["home", "app"] as const)(
    "shows the account's scene on the %s start page",
    async (page) => {
      const look = {
        backdrop: "cliffs",
        pattern: "bayer",
        tone: "aurora",
      } as const;
      await shown(
        page === "app" ? { kind: "app" } : undefined,
        page === "app" ? { kind: "app", blueprints: [blueprint] } : undefined,
        { look }
      );

      expect(
        document.querySelector<HTMLCanvasElement>(
          '[data-slot="backdrop-canvas"]'
        )?.dataset.backdrop
      ).toBe("cliffs");
    }
  );

  it("lets a question held for the models go unsent on Stop, its words kept", async () => {
    const models = Promise.withResolvers<string[]>();
    const { asked } = await shown(undefined, undefined, {
      models: models.promise,
    });

    await act(async () => {
      typeInPrompt(box(), "What waits on me today?");
      await Promise.resolve();
    });
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();
    await act(async () => {
      buttonNamed("Stop")?.click();
      await Promise.resolve();
    });
    await settled();
    await act(async () => {
      models.resolve(["openai/gpt-5"]);
      await models.promise;
    });
    await settled();

    expect({ asked, box: box().textContent }).toStrictEqual({
      asked: [],
      box: "What waits on me today?",
    });
  });
});
