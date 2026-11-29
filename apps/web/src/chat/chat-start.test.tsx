// @vitest-environment happy-dom

import { agentErrors } from "@grasp-os/shared/agent";
import type { Blueprint } from "@grasp-os/shared/apps";
import type {
  ChatAgent,
  ChatMake,
  ChatPlanKind,
  ChatQuestion,
} from "@grasp-os/shared/chat";
import { blueprintIdSchema } from "@grasp-os/shared/ids";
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
import { afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

import type { Repeat } from "../core-connection.ts";
import { CoreTimeoutError, timeoutMs } from "../core.ts";
import type { Loaded } from "../load-from-core.tsx";
import { examplesFor } from "../make/examples.ts";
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
// first question makes the chat with what to make, which the chat keeps.
// Core is faked at its session.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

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

const agent = (id: string, name: string): ChatAgent => ({
  id,
  name,
  face: "",
  job: "",
  model: null,
  own: false,
});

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
 * core whose person may talk to `agents`; the address naming `named`, and
 * the opportunity `from` whose brief the box starts with.
 */
const shown = async (
  make?: ChatMake & { kind: ChatPlanKind },
  ideas?: MakeIdeas,
  {
    agents = [],
    named,
    from,
    models = Promise.resolve(["openai/gpt-5"]),
    modelsAgain = models,
    sends = [],
    creates = [],
    taking = Promise.resolve(true),
  }: {
    agents?: ChatAgent[];
    named?: string;
    from?: Opportunity;
    /** What core says the models are, once it does. */
    models?: Promise<string[]>;
    /** What it says when the page asks again (Try again). */
    modelsAgain?: Promise<string[]>;
    /** How each send goes, in turn, before they all go through: a failure throws. */
    sends?: (Error | undefined)[];
    /** How each making of a chat goes, in turn, before they all go through. */
    creates?: (Error | undefined)[];
    /** When core takes a question sent: at once by default. */
    taking?: Promise<boolean>;
  } = {}
) => {
  const asked: string[] = [];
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
    models: async () => {
      modelReads += 1;
      return await (modelReads === 1 ? models : modelsAgain);
    },
    efforts: async () => await Promise.resolve({}),
    list: async () => await Promise.resolve([]),
    agents: async () => await Promise.resolve(agents),
    send: async (chatId: string, question: ChatQuestion) => {
      keys.push(`send ${question.key}`);
      const { start } = question;
      if (start !== undefined) {
        keys.push(`create ${start.key}`);
        const failure = creates.shift();
        if (failure !== undefined) {
          throw failure;
        }
        const by = start.agentId === undefined ? "" : ` with ${start.agentId}`;
        asked.push(
          `create ${start.title} ${JSON.stringify(start.make ?? null)}${by}`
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
      action: (session: { chats: typeof chats }) => Promise<T>,
      signal?: AbortSignal,
      repeat?: Repeat
    ): Promise<T> => {
      // No connection came in time: what the tab's connection says then.
      if (offline) {
        throw new CoreTimeoutError(timeoutMs);
      }
      return await withSessionOn({ chats })(action, signal, repeat);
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
  const read: Promise<Loaded<MakeIdeas>> | undefined =
    ideas === undefined
      ? undefined
      : Promise.resolve({ state: "ready", data: ideas });
  const page = createRoute({
    getParentRoute: () => shell,
    path: "/",
    component: () => (
      <ChatStart
        agent={named}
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
  return { asked, keys, reach, kept, nameOf, path, goOffline };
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

const pick = async (title: string): Promise<void> => {
  const tile = tiles().find((each) => each.textContent === title);
  await act(async () => {
    tile?.click();
    await Promise.resolve();
  });
  await settled();
};

describe("Chat's page from Make something", () => {
  // The thread's code, which the chat's page a question opens draws: in
  // before any test, as the app loads it ahead, never within a test's time.
  beforeAll(async () => {
    await preloadThread();
  }, 60_000);

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    localStorage.clear();
    forgetActiveChats();
    vi.useRealTimers();
  });

  it("offers an App's blueprints, each filling the box with a sentence naming it, and makes nothing", async () => {
    const { asked } = await shown(
      { kind: "app", project: "project-1" },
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
    const { asked, nameOf } = await shown({
      kind: "app",
      project: "project-1",
    });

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
        'create Track the month-end close {"kind":"app","project":"project-1"}',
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

  it("lets go of a chat whose start core refused for good, and keeps one refused for now to start again", async () => {
    const { path } = await shown(undefined, undefined, {
      creates: [
        agentErrors.create("agent.too_many_chats"),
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
    // The box's words, each time all of them anew.
    const write = async (words: string) => {
      await act(async () => {
        box().replaceChildren();
        typeInPrompt(box(), words);
        await Promise.resolve();
      });
    };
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
    await shown(undefined, undefined, {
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
    const before = notes().length;

    await act(async () => {
      buttonNamed("Try again")?.click();
      await Promise.resolve();
    });
    await settled();

    expect({ before, notes: notes(), box: box().textContent }).toStrictEqual({
      before: 2,
      notes: [],
      box: "What waits on me today?",
    });
  });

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

  it("mentions the agent the address names in the box, so the question goes to it, among those the person may talk to", async () => {
    const { asked } = await shown(undefined, undefined, {
      agents: [agent("organization", "Grasp"), agent("agent-2", "Claire")],
      named: "agent-2",
    });
    const prefilled = [
      ...box().querySelectorAll('[data-slot="token-input-token"]'),
    ].map((chip) => chip.textContent);

    await act(async () => {
      typeInPrompt(box(), "Which invoices are late?");
      await Promise.resolve();
    });
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();

    expect({ prefilled, asked }).toStrictEqual({
      // A chip, which shows the agent's name.
      prefilled: ["Claire"],
      asked: [
        "create @Claire Which invoices are late? null with agent-2",
        'send chat-1 @Claire Which invoices are late? [{"kind":"agent","id":"agent-2"}]',
      ],
    });
  });

  it("mentions the agent the address names even over a new chat's draft the person left, which stays theirs", async () => {
    localStorage.setItem(
      "grasp.chat.draft.user-1.new.chat",
      JSON.stringify({ text: "Half a question", mentions: [] })
    );
    const { asked } = await shown(undefined, undefined, {
      agents: [agent("claire", "Claire")],
      named: "claire",
    });
    await act(async () => {
      typeInPrompt(box(), "Who owes us?");
      await Promise.resolve();
    });
    await act(async () => {
      box().closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();

    expect({
      asked,
      left: localStorage.getItem("grasp.chat.draft.user-1.new.chat"),
    }).toStrictEqual({
      asked: [
        "create @Claire Who owes us? null with claire",
        'send chat-1 @Claire Who owes us? [{"kind":"agent","id":"claire"}]',
      ],
      left: JSON.stringify({ text: "Half a question", mentions: [] }),
    });
  });

  it("mentions nobody for an agent the person may not talk to", async () => {
    await shown(undefined, undefined, {
      agents: [agent("organization", "Grasp")],
      named: "agent-hidden",
    });
    expect(box().textContent).toBe("");
  });
});
