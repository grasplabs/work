// @vitest-environment happy-dom
import { agentErrors } from "@grasp-os/shared/agent";
import type { App } from "@grasp-os/shared/apps";
import type {
  ChatListUpdate,
  ChatQuestion,
  ChatSummary,
  ChatUpdate,
} from "@grasp-os/shared/chat";
import { internalErrors } from "@grasp-os/shared/errors";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import type { ChatSubject } from "@grasp-os/shared/subject";
import { teammateErrors } from "@grasp-os/shared/teammates";
import type { Public as Soul } from "@grasp-os/shared/teammates";
import type { WaitingFeed } from "@grasp-os/shared/waiting";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  getRouteApi,
  useParams,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useEffect } from "react";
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

import { AppStart } from "../apps/app-start.tsx";
import { validateWorkspaceSearch } from "../apps/workspace-search.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import { keepRead } from "../frame/frame-read.ts";
import { waitingFor } from "../home/waiting-feed.tsx";
import { writingMs, tellDesks } from "../teammates/sync.ts";
import { withSessionOn } from "../testing/test-core.ts";
import { typeInto } from "../testing/test-dom.ts";
import { wordsOf } from "../testing/test-words.ts";
import { workflowSearchOf } from "../workflows/page-search.ts";
import { activeChat, forgetActiveChats, setActiveChat } from "./active-chat.ts";
import { openChat, resetChatLayout } from "./chat-layout.ts";
import { LoadedChatPage } from "./chat-page.tsx";
import { ChatPanel } from "./chat-panel.tsx";
import { useChatWith } from "./chat-soul.ts";
import { startOf } from "./chat-starts.ts";
import { slotOf } from "./chat-subject.ts";
import {
  draftFor,
  emptyDraft,
  forgetDrafts,
  keepDraft,
} from "./composer/drafts.ts";
import {
  askQuestion,
  forgetQuestions,
  settleQuestion,
} from "./composer/pending-question.ts";
import type { PendingQuestion } from "./composer/pending-question.ts";
import { useBoxDraft } from "./composer/use-ask.ts";
import {
  GlobalChatProvider,
  useChatAbout,
  useChatPage,
  useGlobalChat,
} from "./global-chat.tsx";
import type { GlobalChat } from "./global-chat.tsx";
import { typeInPrompt } from "./test-typing.ts";

// What Grasp's chat is about, and which chat shows beside an App, in the
// person's own words and presses, against core's chats faked at the
// session. These start from the ways it could go wrong: a chat about an
// App that doesn't say so, or lets its label be taken away; a question
// that says what the person has open after they said not to; an App's page
// that takes their own chat away as they only look, or never gives it
// back; a file picked for one chat sent in another; a link that makes
// a chat about nothing an App's, or one the tab kept from before, asked in
// before core said what it is about; an App given a second chat while its
// own is being found, as it is again on every visit; and a question pressed
// or failed in one chat that is lost, goes to another, or goes twice.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// Loads once a chat is shown: fetched before any test's time runs.
await import("./thread/thread.tsx");

const identity: Identity = {
  userId: "user-1",
  email: "user-1@acme.test",
  name: "user-1",
  role: "builder",
  teams: [],
  staff: false,
  expiresAt: "2026-11-01T09:00:00.000Z",
};

const invoices: ChatSubject = { kind: "app", id: "invoices" };
const invoicesSlot = slotOf(invoices);

/** A Soul of the person's own. */
const ada: Soul = {
  // SAFETY: an ID of the form core gives them, which only core makes.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  teammateId: "tm_0b5d2bd2-7b07-402d-8000-000000000001" as Soul["teammateId"],
  name: "Ada",
  role: "Customer questions",
  hue: "leaf",
  shape: "oval",
  variant: null,
  starter: "answers",
  ownerId: identity.userId,
  ownerName: identity.name,
  offersTimes: false,
  state: "active",
  shared: null,
};

type Item = WaitingFeed["items"][number];

const draftId = (n: number): string =>
  `0b5d2bd2-7b07-402d-8000-0000000000a${n}`;

/** A reply Ada wrote, which waits for the person's word. */
const written = (n: number, more: object = {}): Item => {
  const draft: object = {
    ...ada,
    draftId: draftId(n),
    state: "review",
    subject: `Question ${n}`,
    updatedAt: "2026-10-27T09:00:00.000Z",
    ...more,
  };
  // SAFETY: only what a chat reads of a waiting reply.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return { kind: "teammateDraft", id: draftId(n), draft } as Item;
};

const waitingOf = (items: Item[]): WaitingFeed => ({
  readAt: "2026-10-27T09:00:00.000Z",
  items,
  itemStates: {},
  unread: [],
  unreadNotifications: 0,
});

/** The person's chats: their own, about nothing, the one about the App, and one that set up an agent. */
const own = "chat-own";
const builder = "chat-builder";
const setup = "chat-setup";

const titles: Record<string, string> = {
  [own]: "Quarterly numbers",
  [builder]: "Invoice desk",
  [setup]: "Scout",
};

const summaryOf = (id: string): ChatSummary => ({
  id,
  title: titles[id] ?? id,
  createdAt: "2026-11-01T08:00:00.000Z",
  lastAt: "2026-11-01T08:00:00.000Z",
  running: false,
  waiting: false,
  unread: false,
  make: id === setup ? { kind: "agent" } : null,
  madeAgentId: id === setup ? "scout" : null,
  archived: false,
  about: id === builder ? invoices : null,
  planMode: false,
});

const appNamed = (id: string, name: string): App => ({
  id: appIdSchema.parse(id),
  name,
  description: "",
  owner: "user-1",
  responsible: "user-1",
  audience: null,
  blueprint: null,
  currentVersion: 1,
  liveLabel: "26.11.1",
  archived: false,
  link: null,
  createdAt: "2026-10-01T09:00:00.000Z",
});

/** Core's word on a chat with `question` new in it. */
const updateOf = (at: number, question: ChatQuestion): ChatUpdate => ({
  messages: [
    {
      id: at,
      role: "user",
      ...(question.key === undefined ? {} : { key: question.key }),
      text: question.text,
      at: "2026-11-01T08:00:00.000Z",
    },
  ],
  partial: null,
  running: false,
  stopped: null,
  cutOff: false,
  checking: false,
  waiting: null,
  worked: [],
});

/** Core's first word on chat `id`: what it is about too. */
const firstOf = (id: string): ChatUpdate => ({
  ...updateOf(1, { text: "Hello", model: "openai/gpt-5" }),
  binding: {
    about: id === builder ? invoices : null,
    mode: "default",
    plan: null,
  },
});

/** Core's first word on the person's own chat, had with Ada. */
const withAda = (): ChatUpdate => ({
  ...firstOf(own),
  binding: {
    about: { kind: "teammate", id: ada.teammateId },
    mode: "default",
    plan: null,
  },
});

/** An App with no page yet: it asks what it should do (apps/app-start.tsx). */
const pageless = "pageless";

let root: Root | undefined;

const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 10);
    await promise;
  });
};

/** Grasp's one chat as the page last drew it. */
const seen: {
  chat?: GlobalChat;
  box?: ReturnType<typeof useBoxDraft>;
} = {};

const Probe = () => {
  const chat = useGlobalChat();
  const draft = useBoxDraft(chat.composer);
  useEffect(() => {
    seen.chat = chat;
    seen.box = draft;
  });
  return null;
};

const appRoute = getRouteApi("/_shell/apps/$app");

const workflowRoute = getRouteApi("/_shell/workflows/$workflow");
const chatRoute = getRouteApi("/_shell/chats/$chatId");

/** An App's workspace, as its builders have it: its draft, or Live. */
const WorkspacePage = () => {
  const { env, chat } = validateWorkspaceSearch(appRoute.useSearch());
  const { app } = appRoute.useParams();
  useChatAbout({ kind: "app", id: app }, "Invoices", {
    at: env === "live" ? "live" : "building",
    handedOver: chat,
  });
  return (
    <>
      {app === pageless ? <AppStart app={app} /> : null}
      <ChatPanel />
    </>
  );
};

/** A workflow's page, as its builders have it: its canvas, or its runs. */
const WorkflowPage = () => {
  const { view } = workflowSearchOf(workflowRoute.useSearch());
  const { workflow } = workflowRoute.useParams();
  useChatAbout({ kind: "workflow", id: workflow }, "Intake", {
    at: view === undefined ? "building" : "live",
  });
  return <ChatPanel />;
};

/** An App as one who only uses it has it, at an address of its own here. */
const UsedPage = () => {
  const { app } = useParams({ strict: false });
  if (app === undefined) {
    throw new Error("Missing App");
  }
  useChatPage({ kind: "app", id: app }, app, "reading");
  return <ChatPanel />;
};

/** Where a chat with Ada is opened from. */
const DoorPage = () => {
  const { chatWith } = useChatWith();
  return (
    <>
      <button
        onClick={() => {
          void chatWith(ada);
        }}
        type="button"
      >
        Chat
      </button>
      <button
        onClick={() => {
          void chatWith(ada, { fresh: true });
        }}
        type="button"
      >
        New chat with Ada
      </button>
    </>
  );
};

const ChatsPage = () => {
  const { chatId } = chatRoute.useParams();
  return (
    <LoadedChatPage chatId={chatId} page={chatRoute.useLoaderData().page} />
  );
};

/** How core answers, where a test says otherwise. */
interface Answers {
  /** Asking for an App's own chats. */
  forSubject?: (subject: ChatSubject) => Promise<ChatSummary[]>;
  /** Taking each question, before it does. */
  taking?: () => Promise<void>;
  /** A follow's first word on a chat. */
  following?: (chatId: string) => Promise<ChatUpdate>;
  /** Who a teammate is. */
  teammate?: (input: { teammateId: string }) => Promise<unknown>;
  /** What its playbook says. */
  playbook?: () => Promise<string>;
  /** What core's list has of a chat. */
  summary?: (chatId: string) => Promise<ChatSummary>;
  /** What waits on the person, as Home last read it. */
  waits?: WaitingFeed;
  /** The models a question may name. */
  models?: string[];
}

/** The app at `address`, the questions core was sent, and where each file went. */
const opened = async (
  address: string,
  {
    forSubject = async () => await Promise.resolve([summaryOf(builder)]),
    taking,
    following,
    teammate,
    playbook = async () => await Promise.resolve("Be kind."),
    summary = async (id) => await Promise.resolve(summaryOf(id)),
    waits,
    models = ["openai/gpt-5"],
  }: Answers = {}
) => {
  const sent: { chatId: string; question: ChatQuestion }[] = [];
  const attached: { chatId: string; name: string }[] = [];
  /** Who follows each chat, and hears of each question core took in it. */
  const follows = new Map<string, (update: ChatUpdate) => void>();
  const chats = {
    markRead: async () => await Promise.resolve(0),
    offered: async () => await Promise.resolve({ models, efforts: {} }),
    listForSubject: forSubject,
    watchList: async (onUpdate: (update: ChatListUpdate) => void) => {
      onUpdate({
        kind: "first",
        chats: [summaryOf(own), summaryOf(builder)],
        archived: 0,
        searchComplete: true,
      });
      return await Promise.withResolvers<never>().promise;
    },
    attachFile: async (chatId: string, file: { name: string }) => {
      attached.push({ chatId, name: file.name });
      return await Promise.resolve({
        id: file.name,
        name: file.name,
        type: "csv",
      });
    },
    send: async (chatId: string, question: ChatQuestion) => {
      sent.push({ chatId, question });
      await taking?.();
      follows.get(chatId)?.(updateOf(sent.length + 1, question));
    },
    summary,
    watch: async (
      chatId: string,
      _after: number | null,
      onUpdate: (update: ChatUpdate) => void
    ) => {
      const first =
        following === undefined ? firstOf(chatId) : await following(chatId);
      follows.set(chatId, onUpdate);
      onUpdate(first);
      return await Promise.withResolvers<never>().promise;
    },
  };
  const core = {
    withSession: withSessionOn({
      chats,
      apps: {
        list: async () =>
          await Promise.resolve([appNamed("invoices", "Invoices")]),
      },
      workflowResources: { list: async () => await Promise.resolve([]) },
      ...(teammate === undefined
        ? {}
        : {
            teammates: {
              get: teammate,
              playbook: async () => ({ items: [{ body: await playbook() }] }),
            },
          }),
      connections: {
        agent: async (id: string) =>
          await Promise.resolve({ id, name: "Scout" }),
        list: async () => await Promise.resolve([]),
        catalog: async () => await Promise.resolve({ entries: [] }),
      },
    }),
  };
  if (waits !== undefined) {
    // SAFETY: a stand-in for the tab's connection, which only keeps what was read.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    keepRead(core as never, waitingFor(identity.role), waits);
  }
  const rootRoute = createRootRoute({ component: Outlet });
  const shell = createRoute({
    getParentRoute: () => rootRoute,
    id: "_shell",
    beforeLoad: () => ({ identity }),
    component: () => (
      <SidebarProvider>
        <GlobalChatProvider>
          <Probe />
          <Outlet />
        </GlobalChatProvider>
      </SidebarProvider>
    ),
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      shell.addChildren([
        createRoute({
          getParentRoute: () => shell,
          path: "/apps/$app",
          validateSearch: validateWorkspaceSearch,
          component: WorkspacePage,
        }),
        createRoute({
          getParentRoute: () => shell,
          path: "/workflows/$workflow",
          validateSearch: workflowSearchOf,
          component: WorkflowPage,
        }),
        createRoute({
          getParentRoute: () => shell,
          path: "/door",
          component: DoorPage,
        }),
        createRoute({
          getParentRoute: () => shell,
          path: "/reading/$app",
          component: UsedPage,
        }),
        createRoute({
          getParentRoute: () => shell,
          path: "/chats/$chatId",
          loader: ({ params: { chatId } }) => ({
            page:
              startOf(String(chatId)) === undefined
                ? loadFromCore(
                    // SAFETY: a stand-in for the parts of core's API the page reads.
                    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
                    core as never,
                    async (session) =>
                      await session.chats.summary(String(chatId))
                  )
                : undefined,
          }),
          component: ChatsPage,
        }),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [address] }),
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
  return {
    sent,
    attached,
    /** Core says something new of a chat that is followed. */
    hears: async (chatId: string, update: ChatUpdate) => {
      act(() => {
        follows.get(chatId)?.(update);
      });
      await settled();
    },
    at: () => router.state.location.href,
    go: async (to: string) => {
      await act(async () => {
        router.history.push(to);
        await router.load();
      });
      await settled();
    },
  };
};

/** A button or a link by its name, its words or its label. */
const control = (name: string): HTMLElement | undefined =>
  [...document.querySelectorAll<HTMLElement>("button, a")].find(
    (each) => each.getAttribute("aria-label") === name || wordsOf(each) === name
  );

const press = async (name: string): Promise<void> => {
  const pressed = control(name);
  if (pressed === undefined) {
    throw new Error(`No ${name} to press`);
  }
  await act(async () => {
    pressed.click();
    await Promise.resolve();
  });
  await settled();
};

/** How many replies wait to be checked, as the line over the box says it. */
const readyLine = () =>
  /\d repl(?:y is|ies are) ready/u.exec(document.body.textContent)?.[0];

/** The labels over the box, and whether each can be taken away. */
const labels = () =>
  [...document.querySelectorAll<HTMLElement>('[data-slot="badge"]')].map(
    (each) => ({
      says: wordsOf(each),
      goes: each.getAttribute("href"),
      removable: each.querySelector("button") !== null,
    })
  );

const asked = async (text: string): Promise<void> => {
  const box = document.querySelector('[role="textbox"]');
  if (box === null) {
    throw new Error("No box to ask in");
  }
  await act(async () => {
    typeInPrompt(box, text);
    await Promise.resolve();
  });
  await act(async () => {
    box.closest("form")?.requestSubmit();
    await Promise.resolve();
  });
  await settled();
};

/** The boxes on a pageless App's page: in the page itself, and the dock's. */
const boxes = (): Record<"page" | "dock", Element | undefined> => {
  const [page, dock] = document.querySelectorAll('[role="textbox"]');
  return { page, dock };
};

/** Sends what box `which` holds. */
const sendIn = async (which: "page" | "dock"): Promise<void> => {
  await act(async () => {
    boxes()[which]?.closest("form")?.requestSubmit();
    await Promise.resolve();
  });
  await settled();
};

/** The open menu's items, by what each says. */
const menuItems = () =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
    (each) => ({ each, says: wordsOf(each) })
  );

/** Core's word on a chat it has none of. */
const noChat = async () => {
  await Promise.resolve();
  throw agentErrors.create("agent.chat_not_found");
};

/** Presses Fix on the page, which asks `text` in the App's chat. */
const fixes = async (about: ChatSubject, text: string): Promise<void> => {
  await act(async () => {
    seen.chat?.askAbout(about, text);
    await Promise.resolve();
  });
  await settled();
};

/** Core's first word on a chat about `about`, with nothing asked in it yet. */
const emptyAbout = (about: ChatSubject | null): ChatUpdate => ({
  messages: [],
  partial: null,
  running: false,
  stopped: null,
  cutOff: false,
  checking: false,
  waiting: null,
  worked: [],
  binding: { about, mode: "default", plan: null },
});

/** Pastes file `name` in the box, where the cursor is. */
const pasted = async (name: string): Promise<void> => {
  const data = new DataTransfer();
  data.items.add(new File(["a,b"], name, { type: "text/csv" }));
  await act(async () => {
    document.querySelector('[role="textbox"]')?.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      })
    );
    await Promise.resolve();
  });
  await settled();
};

/** What the part of the page at `selector` reads. */
const wordsIn = (selector: string): string =>
  document.querySelector(selector)?.textContent ?? "";

/** The files the box shows, and those it would send. */
const filesHere = () => ({
  shown: ["for-the-app.csv", "for-me.csv"].filter((name) =>
    wordsIn('[role="textbox"]').includes(name)
  ),
  sends: seen.box?.inlineFiles.map(({ file }) => file.name),
});

/** How Ada says hello. */
const hello = "Hi, I’m Ada 👋";
/** The same to the person whose new Soul Ada is, by their first name, and what it asks them. */
const firstHello = "Hi user-1, I’m Ada 👋";
const firstQuestion = "What would you like me to help with most?";
/** Whether Ada says it. */
const greets = (): boolean => document.body.textContent.includes(hello);

/** Whether the chat is Ada's to the eye: Ada says hello, and the box is to them. */
const isAdas = (): boolean =>
  greets() &&
  document
    .querySelector('[role="textbox"]')
    ?.getAttribute("aria-placeholder") === "Message Ada…";

/** Whom the bar over the chat says it is with. */
const names = (): string[] =>
  ["Ada", "Bea"].filter((name) => control(`About ${name}`) !== undefined);

/** The answers a new Soul has to press. */
const answers = () =>
  document.querySelectorAll<HTMLElement>('[data-slot="questionnaire-choice"]');

/** Types `words` where any other answer goes, and presses Enter there; the field it is in. */
const typedAnswer = async (words: string) => {
  const field = document.querySelector<HTMLInputElement>(
    '[data-slot="questionnaire-input"] input'
  );
  act(() => {
    field?.focus();
  });
  await typeInto(field, words);
  await act(async () => {
    field?.dispatchEvent(
      new KeyboardEvent("keydown", {
        key: "Enter",
        bubbles: true,
        cancelable: true,
      })
    );
    await Promise.resolve();
  });
  await settled();
  return field;
};

/** Whose head is the first on the page. */
const head = (): string | undefined =>
  document.querySelector<HTMLElement>('[data-slot="soul-head"]')?.dataset.soul;

describe("what Grasp's chat is about", () => {
  beforeEach(() => {
    openChat();
    setActiveChat(own, "chat");
  });

  afterEach(async () => {
    act(() => {
      root?.unmount();
    });
    // Its chat's watch stops a moment after.
    await settled();
    root = undefined;
    vi.restoreAllMocks();
    document.body.replaceChildren();
    localStorage.clear();
    forgetDrafts();
    forgetQuestions();
    sessionStorage.clear();
    forgetActiveChats();
    resetChatLayout();
  });

  it("stands over a bound chat's box as a label nothing takes away, which leads to its App from the chat's own page", async () => {
    const { at } = await opened(`/chats/${builder}`);
    const onItsPage = labels();
    await press("Invoices");

    expect({ onItsPage, at: at(), inItsApp: labels() }).toStrictEqual({
      onItsPage: [
        {
          says: "Invoices",
          goes: `/apps/invoices?chat=${builder}&env=draft`,
          removable: false,
        },
      ],
      at: "/apps/invoices?env=draft",
      inItsApp: [{ says: "Invoices", goes: null, removable: false }],
    });
  });

  it("ends the thread at its last message while nothing went wrong", async () => {
    const first = firstOf(own);
    await opened(`/chats/${own}`, {
      following: async () =>
        await Promise.resolve({
          ...first,
          messages: [
            ...first.messages,
            {
              id: 2,
              role: "assistant",
              text: "Hello, how can I help?",
              code: [],
              tools: [],
              end: "done",
              at: "2026-11-01T08:00:01.000Z",
            },
          ],
        }),
    });
    const rows = document.querySelectorAll(
      '[data-slot="message-scroller-item"]'
    );

    expect([...rows].map((row) => row.textContent !== "")).toStrictEqual([
      true,
      true,
    ]);
  });

  it("says what the person has open with each question of their own chat, until they take its label away: then none does, until they open another App", async () => {
    const { sent, go } = await opened("/reading/invoices");
    const open = labels();
    await asked("Who owes us?");
    await press("Remove Viewing invoices");
    const without = labels();
    await asked("And who paid?");
    await go("/reading/ledger");
    await asked("What is this?");

    expect({
      open,
      without,
      sent: sent.map(({ chatId, question }) => ({
        chatId,
        viewing: question.viewing,
        says: "viewing" in question,
      })),
    }).toStrictEqual({
      open: [{ says: "Viewing invoices", goes: null, removable: true }],
      without: [],
      sent: [
        { chatId: own, viewing: invoices, says: true },
        { chatId: own, viewing: undefined, says: false },
        { chatId: own, viewing: { kind: "app", id: "ledger" }, says: true },
      ],
    });
  });

  it("says nothing of what the person has open in a chat with a teammate", async () => {
    const first = firstOf(own);
    const { sent } = await opened("/reading/invoices", {
      following: async () =>
        await Promise.resolve({
          ...first,
          binding: {
            about: { kind: "teammate", id: "tm_finn" },
            mode: "default",
            plan: null,
          },
        }),
    });
    await asked("Who are you?");

    expect({
      labels: labels(),
      sent: sent.map(({ chatId, question }) => ({
        chatId,
        says: "viewing" in question,
      })),
    }).toStrictEqual({ labels: [], sent: [{ chatId: own, says: false }] });
  });

  it("names the Soul a chat is with once core has said, keeping what is being typed", async () => {
    const said = Promise.withResolvers<unknown>();
    const reads: string[] = [];
    await opened(`/chats/${own}`, {
      following: async () => await Promise.resolve(withAda()),
      teammate: async ({ teammateId }) => {
        reads.push(teammateId);
        return await said.promise;
      },
    });
    const box = document.querySelector<HTMLElement>('[role="textbox"]');
    if (box === null) {
      throw new Error("No box to ask in");
    }
    await act(async () => {
      box.focus();
      typeInPrompt(box, "Can you");
      await Promise.resolve();
    });
    const before = control("About Ada") !== undefined;
    await act(async () => {
      said.resolve(ada);
      await Promise.resolve();
    });
    await settled();
    const pill = control("About Ada");
    const drawn = pill?.querySelector<HTMLElement>('[data-slot="soul-head"]');

    expect({
      reads,
      before,
      says: pill === undefined ? undefined : wordsOf(pill),
      back: control("Back to Souls")?.getAttribute("href"),
      labels: labels(),
      look: drawn?.dataset.soul,
      placeholder: box.getAttribute("aria-placeholder"),
      typed: wordsOf(box),
      typing: document.activeElement === box,
    }).toStrictEqual({
      // Once for who it is, and once for how it starts.
      reads: [ada.teammateId, ada.teammateId],
      before: false,
      says: "Ada",
      back: "/souls",
      labels: [],
      look: "oval-leaf",
      placeholder: "Message Ada…",
      typed: "Can you",
      typing: true,
    });
  });

  it("has the Soul a chat is with as it is now: under its new name and colour, and no more once it is gone", async () => {
    const said: Soul[] = [ada];
    const door = await opened("/door", {
      forSubject: async () => await Promise.resolve([summaryOf(own)]),
      following: async () => await Promise.resolve(withAda()),
      teammate: async () => {
        const [soul] = said;
        await Promise.resolve();
        if (soul === undefined) {
          throw teammateErrors.create("teammate.not_found");
        }
        return soul;
      },
    });
    // The way in says whom it is with, as it was then.
    await press("Chat");
    const changed = async (soul?: Soul) => {
      said.splice(0, 1, ...(soul === undefined ? [] : [soul]));
      await act(async () => {
        await tellDesks();
      });
      await settled();
      return { names: names(), head: head() };
    };
    const before = { names: names(), head: head() };
    const renamed = await changed({ ...ada, name: "Bea", hue: "rose" });
    const gone = await changed();

    expect({
      at: door.at(),
      before,
      renamed,
      gone,
      titled: document.body.textContent.includes("Quarterly numbers"),
    }).toStrictEqual({
      at: `/chats/${own}`,
      before: { names: ["Ada"], head: "oval-leaf" },
      renamed: { names: ["Bea"], head: "oval-rose" },
      gone: { names: [], head: undefined },
      titled: true,
    });
  });

  it("opens the last chat the person had with a Soul, and a new one where there is none, which its first question makes", async () => {
    const about = { kind: "teammate", id: ada.teammateId } as const;
    const asks: ChatSubject[] = [];
    const had = [summaryOf(own), summaryOf(setup)];
    const loads = Promise.withResolvers<ChatUpdate>();
    const taken = Promise.withResolvers<null>();
    const begins = Promise.withResolvers<ChatUpdate>();
    let made = false;
    const door = await opened("/door", {
      forSubject: async (subject) => {
        asks.push(subject);
        return await Promise.resolve(had.splice(0));
      },
      // Core has no chat before its first question.
      following: async (chatId) => {
        await Promise.resolve();
        if (chatId !== own && !made) {
          throw agentErrors.create("agent.chat_not_found");
        }
        return await (chatId === own ? loads : begins).promise;
      },
      taking: async () => {
        await taken.promise;
        made = true;
      },
      teammate: async () => await Promise.resolve(ada),
    });
    // A new one, twice over, and left with nothing asked in it.
    await press("New chat with Ada");
    const abandoned = door.at();
    await door.go("/door");
    await press("New chat with Ada");
    const again = door.at();
    await door.go("/door");
    await press("Chat");
    const last = door.at();
    // Its hello waits for what the chat holds, which may be more than fits.
    const greeted = [greets()];
    await act(async () => {
      loads.resolve(withAda());
      await Promise.resolve();
    });
    await settled();
    greeted.push(greets());
    await door.go("/door");
    await press("Chat");
    const fresh = door.at();
    const pill = control("About Ada") !== undefined;
    greeted.push(greets());
    await asked("What is new?");
    // The question on its way, then taken, then in what core has of the chat.
    greeted.push(greets());
    taken.resolve(null);
    await settled();
    greeted.push(greets());
    await act(async () => {
      begins.resolve(withAda());
      await Promise.resolve();
    });
    await settled();
    greeted.push(greets());
    const [{ chatId, question } = {}] = door.sent;

    expect({
      asks,
      again,
      last,
      greeted,
      isNew: ![own, builder, setup].includes(chatId ?? own),
      fresh,
      pill,
      about: question?.about,
      start: question?.start,
      timeZone: question?.timeZone,
    }).toStrictEqual({
      asks: [about, about],
      // The one still empty is the new one, and never the last one.
      again: abandoned,
      last: `/chats/${own}`,
      greeted: [false, true, true, true, true, true],
      isNew: true,
      fresh: `/chats/${chatId ?? ""}`,
      pill: true,
      about,
      start: { key: question?.start?.key, title: "What is new?", about },
      // A routine it asks for runs by the clock of this page.
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    });
  });

  it("has nothing to press in a new chat with a Soul but its box, and no model to choose", async () => {
    const door = await opened("/door", {
      forSubject: async () => await Promise.resolve([]),
      following: async () => {
        await Promise.resolve();
        throw agentErrors.create("agent.chat_not_found");
      },
      taking: async () => {
        await Promise.withResolvers<never>().promise;
      },
      teammate: async () => await Promise.resolve(ada),
    });
    await press("New chat with Ada");
    await settled();
    const model = document.querySelector('[aria-label^="Model"]');

    expect({
      asked: door.sent.length,
      model,
      // Its hello, and what it does, are all that stands there.
      under: [...document.querySelectorAll('[data-slot="bubble"]')].at(-1)
        ?.parentElement?.nextElementSibling,
    }).toStrictEqual({ asked: 0, model: null, under: null });
  });

  it("says in a Soul's chat how many of its replies wait to be checked, and leads to the first, never one that is going out", async () => {
    const going = { state: "queued", sendAt: "2026-10-27T09:01:00.000Z" };
    const another = "tm_0b5d2bd2-7b07-402d-8000-000000000002";
    await opened(`/chats/${own}`, {
      following: async () => await Promise.resolve(withAda()),
      teammate: async () => await Promise.resolve(ada),
      waits: waitingOf([
        written(1, { teammateId: another }),
        written(2, { delivery: going }),
        written(3),
        written(4),
      ]),
    });
    const line = [...document.querySelectorAll("a")].find(({ textContent }) =>
      textContent.includes("ready for you to check")
    );

    expect({
      says: line?.textContent,
      leads: line?.getAttribute("href"),
    }).toStrictEqual({
      says: "2 replies are ready for you to check",
      leads: `/souls?item=${ada.teammateId}&draft=${draftId(3)}`,
    });
  });

  it.each([
    {
      who: "its own job to who may read its playbook",
      rights: ["playbook"],
      playbook:
        "Answer customers in one mail. Refunds are mine.\n## Use when an order is late\n## Use when something broke\n## Use when somebody is angry",
      says: "What I do: Answer customers in one mail.",
    },
    {
      who: "its first chat as its playbook has it, before anything else",
      rights: ["playbook"],
      playbook:
        "I answer customers.\n## Use when an order is late\n## First chat\nI write the answers to your customers.\n- Which orders are late?\n- Write that an order is late",
      says: "I write the answers to your customers.",
    },
    {
      who: "its job where an ask of its first chat is too long",
      rights: ["playbook"],
      playbook:
        "I answer customers.\n## Use when an order is late\n## First chat\nI write your answers.\n- Which orders are late?\n- Write to all who wait for an order since last week",
      says: "I answer customers.",
    },
    {
      who: "its job behind a word of ours where it isn't said of itself",
      rights: ["playbook"],
      playbook: "Je houdt de facturen bij.\n## Use when een factuur te laat is",
      says: "What I do: Je houdt de facturen bij.",
    },
    {
      who: "its role alone to anybody else",
      rights: [],
      playbook:
        "Never to be read.\n## Use when it is secret\n## First chat\nI write secrets.\n- Tell one\n- Tell two",
      says: "What I do: Customer questions.",
    },
    {
      who: "nothing more where its playbook names no requests",
      rights: ["playbook"],
      playbook: "Ask for what is missing.",
      says: "What can I help you with?",
    },
    {
      who: "nothing more where core can't say, asked once",
      rights: ["playbook"],
      playbook: undefined,
      says: "What can I help you with?",
    },
  ])(
    "opens a new chat with a Soul with $who",
    async ({ rights, playbook, says }) => {
      let read = 0;
      const door = await opened("/door", {
        forSubject: async () => await Promise.resolve([]),
        following: async () => {
          await Promise.resolve();
          throw agentErrors.create("agent.chat_not_found");
        },
        taking: async () => {
          await Promise.withResolvers<never>().promise;
        },
        teammate: async () =>
          await Promise.resolve({ ...ada, generation: 1, rights }),
        playbook: async () => {
          read += 1;
          await Promise.resolve();
          if (playbook === undefined) {
            throw internalErrors.create("internal.unexpected");
          }
          return playbook;
        },
      });
      await press("New chat with Ada");
      await settled();
      // Hello first, and then what it does, each a message of its own.
      const said = [hello, says].map((words) =>
        [...document.querySelectorAll('[data-slot="bubble"]')].some(
          ({ textContent }) => textContent === words
        )
      );
      expect({ said, read, asked: door.sent.length }).toStrictEqual({
        said: [true, true],
        read: rights.length,
        asked: 0,
      });
    }
  );

  it("asks its person what a new Soul can help with, and sends the answer they press as their own message", async () => {
    const fresh: Soul = { ...ada, role: "" };
    const playbook = vi.fn<() => Promise<string>>(
      async () => await Promise.resolve("")
    );
    const door = await opened("/door", {
      playbook,
      forSubject: async () => await Promise.resolve([]),
      following: noChat,
      taking: async () => {
        await Promise.withResolvers<never>().promise;
      },
      teammate: async () => await Promise.resolve(fresh),
    });
    await press("New chat with Ada");
    await settled();
    await vi.waitFor(() => {
      expect(answers()).toHaveLength(4);
    });
    expect(document.body.textContent).toContain(firstQuestion);
    act(() => {
      // As a mouse presses it: the keys move among them first.
      answers()[0]?.dispatchEvent(
        new MouseEvent("click", { bubbles: true, cancelable: true, detail: 1 })
      );
    });
    await vi.waitFor(() => {
      expect(door.sent).toHaveLength(1);
    });
    await settled();
    // What it asked stays over the answer, with nothing left to press. Nothing
    // is read of work it hasn't got, which a later chat would go by.
    expect({
      text: door.sent[0]?.question.text,
      about: door.sent[0]?.question.about,
      asked: document.body.textContent.includes(firstQuestion),
      greets: document.body.textContent.includes(firstHello),
      choices: answers().length,
      read: playbook.mock.calls.length,
    }).toStrictEqual({
      text: "Keep up with my email",
      about: { kind: "teammate", id: ada.teammateId },
      asked: true,
      greets: true,
      choices: 0,
      read: 0,
    });
  });

  it("keeps an answer to a new Soul's question that didn't go, to send again, with the cursor in the box", async () => {
    let refuses = true;
    const door = await opened("/door", {
      forSubject: async () => await Promise.resolve([]),
      following: noChat,
      taking: async () => {
        await Promise.resolve();
        if (refuses) {
          throw agentErrors.create("agent.busy");
        }
      },
      teammate: async () => await Promise.resolve({ ...ada, role: "" }),
    });
    await press("New chat with Ada");
    await settled();
    await vi.waitFor(() => {
      expect(answers()).toHaveLength(4);
    });
    await typedAnswer("Plan my trips");
    await vi.waitFor(async () => {
      await settled();
      expect(control("Try again")).toBeDefined();
    });
    const kept = {
      answer: document.body.textContent.includes("Plan my trips"),
      why: document.body.textContent.includes("Not sent."),
      inBox: document.activeElement?.getAttribute("role"),
    };
    refuses = false;
    await press("Try again");
    await settled();

    expect({
      kept,
      again: control("Try again") !== undefined,
      sent: door.sent.map(({ question: { text } }) => text),
      keys: new Set(door.sent.map(({ question: { key } }) => key)).size,
    }).toStrictEqual({
      kept: { answer: true, why: true, inBox: "textbox" },
      again: false,
      sent: ["Plan my trips", "Plan my trips"],
      keys: 1,
    });
  });

  it("sends no answer, typed or pressed, while there is no model to answer it", async () => {
    const door = await opened("/door", {
      forSubject: async () => await Promise.resolve([]),
      following: noChat,
      models: [],
      teammate: async () => await Promise.resolve({ ...ada, role: "" }),
    });
    await press("New chat with Ada");
    await settled();
    await vi.waitFor(() => {
      expect(answers()).toHaveLength(4);
    });
    await act(async () => {
      answers()[0]?.click();
      await Promise.resolve();
    });
    const field = await typedAnswer("Plan my trips");

    expect({ sent: door.sent.length, typed: field?.value }).toStrictEqual({
      sent: 0,
      typed: "Plan my trips",
    });
  });

  it.each([
    { kept: "what a Soul asked first", askedFirst: true as const },
    { kept: "the hello of a Soul with work", askedFirst: undefined },
  ])(
    "keeps over a chat $kept, whatever work the Soul has now",
    async ({ askedFirst }) => {
      const first = withAda();
      await opened(`/chats/${own}`, {
        following: async () =>
          await Promise.resolve({
            ...first,
            binding: {
              about: { kind: "teammate", id: ada.teammateId },
              mode: "default",
              plan: null,
              ...(askedFirst === undefined ? {} : { askedFirst }),
            },
          }),
        teammate: async () =>
          await Promise.resolve(
            askedFirst === undefined ? { ...ada, role: "" } : ada
          ),
      });

      expect({
        asked: document.body.textContent.includes(firstQuestion),
        byName: document.body.textContent.includes(firstHello),
      }).toStrictEqual({
        asked: askedFirst === true,
        byName: askedFirst === true,
      });
    }
  );

  it("reads a new Soul again once an answer ends, in which it may have taken work on, until it has some", async () => {
    let soul: Soul = { ...ada, role: "" };
    const teammate = vi.fn<() => Promise<Soul>>(
      async () => await Promise.resolve(soul)
    );
    const chat = await opened(`/chats/${own}`, {
      following: async () => await Promise.resolve(withAda()),
      teammate,
      waits: waitingOf([]),
    });
    /** How often it is read for one more answer. */
    const answer = async (): Promise<number> => {
      await chat.hears(own, { ...withAda(), running: true });
      const before = teammate.mock.calls.length;
      await chat.hears(own, { ...withAda(), running: false });
      await settled();
      return teammate.mock.calls.length - before;
    };

    const filler = await answer();
    soul = ada;
    const job = await answer();

    expect([filler, job, await answer()]).toStrictEqual([1, 1, 0]);
  });

  it("counts a reply the Soul was asked for in the chat once the answer ends, and again when it is written", async () => {
    const chat = await opened(`/chats/${own}`, {
      following: async () => await Promise.resolve(withAda()),
      teammate: async () => await Promise.resolve(ada),
      waits: waitingOf([written(1)]),
    });
    const read = vi
      .spyOn(waitingFor(identity.role), "read")
      .mockResolvedValueOnce(
        waitingOf([written(1), written(2, { state: "writing" })])
      )
      .mockResolvedValue(waitingOf([written(1), written(2)]));
    await chat.hears(own, { ...withAda(), running: true });

    expect([readyLine(), read.mock.calls.length]).toStrictEqual([
      "1 reply is ready",
      0,
    ]);

    await chat.hears(own, { ...withAda(), running: false });

    expect([readyLine(), read.mock.calls.length]).toStrictEqual([
      "1 reply is ready",
      1,
    ]);

    await act(async () => {
      await vi.waitFor(
        () => {
          expect(read).toHaveBeenCalledTimes(2);
        },
        { timeout: 2 * writingMs }
      );
    });

    expect(readyLine()).toBe("2 replies are ready");
  });

  it("shows the model selector in a Soul's chat when its model could not be called", async () => {
    const at = "2026-10-27T09:00:05.000Z";
    const failedAda = (): ChatUpdate => ({
      ...withAda(),
      messages: [
        {
          id: 1,
          role: "user",
          text: "Hello",
          at,
        },
        {
          id: 2,
          role: "assistant",
          text: "",
          code: [],
          tools: [],
          end: "failed",
          failure: "model.provider_unavailable",
          at,
        },
      ],
    });
    await opened("/door", {
      forSubject: async () => await Promise.resolve([summaryOf(own)]),
      following: async () => await Promise.resolve(failedAda()),
      teammate: async () => await Promise.resolve(ada),
    });
    await press("Chat");
    await settled();

    expect(document.querySelector('[aria-label^="Model"]')).not.toBeNull();
  });

  it("keeps a new chat with a Soul that Soul's beside another page too, all the way to what core has of it", async () => {
    const taken = Promise.withResolvers<null>();
    const begins = Promise.withResolvers<ChatUpdate>();
    let made = false;
    const door = await opened("/door", {
      forSubject: async () => await Promise.resolve([]),
      following: async (chatId) => {
        await Promise.resolve();
        if (chatId !== own && !made) {
          throw agentErrors.create("agent.chat_not_found");
        }
        return await begins.promise;
      },
      taking: async () => {
        await taken.promise;
        made = true;
      },
      teammate: async () => await Promise.resolve(ada),
    });
    await press("Chat");
    await door.go("/reading/invoices");
    const stood = [isAdas()];
    await asked("What is new?");
    // On its way, then taken, then in what core has of the chat.
    stood.push(isAdas());
    taken.resolve(null);
    await settled();
    stood.push(isAdas());
    await act(async () => {
      begins.resolve(withAda());
      await Promise.resolve();
    });
    await settled();
    stood.push(isAdas());

    expect(stood).toStrictEqual([true, true, true, true]);
  });

  it("keeps a new chat that Soul's while core has it but not yet whom it is with", async () => {
    const begins = Promise.withResolvers<ChatUpdate>();
    await opened("/door", {
      forSubject: async () => await Promise.resolve([]),
      following: async () => await begins.promise,
      taking: async () => {
        await Promise.withResolvers<never>().promise;
      },
      teammate: async () => await Promise.resolve(ada),
    });
    await press("New chat with Ada");
    await settled();
    await asked("What is new?");
    await settled();
    const stood = [names()];
    await act(async () => {
      begins.resolve({ ...firstOf(own), messages: [] });
      await Promise.resolve();
    });
    await settled();
    stood.push(names());

    expect(stood).toStrictEqual([["Ada"], ["Ada"]]);
  });

  it("lets a Soul be unpinned with no chat left with it, on the chat's page and beside another, paused too", async () => {
    const pins = `grasp.soul.pins:${identity.userId}`;
    localStorage.setItem(pins, JSON.stringify([ada.teammateId]));
    try {
      const door = await opened("/door", {
        forSubject: async () => await Promise.resolve([]),
        following: noChat,
        summary: noChat,
        teammate: async () =>
          await Promise.resolve({ ...ada, ownerId: "user-2", state: "paused" }),
      });
      await press("Chat");
      await press("More for this chat");
      const onPage = menuItems();
      await act(async () => {
        onPage[0]?.each.click();
        await Promise.resolve();
      });
      await settled();
      const kept = localStorage.getItem(pins);
      await door.go("/reading/invoices");
      await press("More actions");
      const beside = menuItems();

      expect({
        onPage: onPage.map(({ says }) => says),
        kept,
        beside: beside.map(({ says }) => says),
      }).toStrictEqual({
        onPage: ["Unpin from sidebar"],
        kept: "[]",
        beside: ["Open as a page", "New chat", "Pin to sidebar"],
      });
    } finally {
      localStorage.removeItem(pins);
    }
  });

  it("holds a Soul's hello in a chat still being read, whatever was asked there meanwhile", async () => {
    const loads = Promise.withResolvers<ChatUpdate>();
    await opened("/door", {
      forSubject: async () => await Promise.resolve([summaryOf(own)]),
      following: async () => await loads.promise,
      taking: async () => await Promise.withResolvers<never>().promise,
      teammate: async () => await Promise.resolve(ada),
    });
    await press("Chat");
    await asked("And this one?");
    const reading = {
      asks: document.body.textContent.includes("And this one?"),
      greets: greets(),
    };
    await act(async () => {
      loads.resolve(withAda());
      await Promise.resolve();
    });
    await settled();

    expect({ reading, greets: greets() }).toStrictEqual({
      reading: { asks: true, greets: false },
      greets: true,
    });
  });

  it("says hello in a new chat with a Soul that can't be followed, and why once something is asked there", async () => {
    await opened("/door", {
      forSubject: async () => await Promise.resolve([]),
      following: async () => {
        await Promise.resolve();
        throw agentErrors.create("agent.too_many_watches");
      },
      teammate: async () => await Promise.resolve(ada),
    });
    await press("Chat");
    const before = greets();
    await asked("What is new?");

    expect({
      before,
      greets: greets(),
      why: document.body.textContent.includes("Too much is open"),
    }).toStrictEqual({ before: true, greets: true, why: true });
  });

  it("says why a chat with a Soul can't be read, with no hello over it", async () => {
    await opened("/door", {
      forSubject: async () => await Promise.resolve([summaryOf(own)]),
      following: async () => {
        await Promise.resolve();
        throw agentErrors.create("agent.too_many_watches");
      },
      teammate: async () => await Promise.resolve(ada),
    });
    await press("Chat");

    expect({
      says: document.body.textContent.includes("Too much is open"),
      greets: greets(),
    }).toStrictEqual({ says: true, greets: false });
  });

  it("keeps the person's own chat beside an App they look at, turns to the App's where they build it, and goes back in one press", async () => {
    const { at } = await opened("/apps/invoices?env=live");
    const live = seen.chat?.chatId;
    await press("Edit with Grasp");
    const building = { at: at(), chat: seen.chat?.chatId };
    await press("Back to Quarterly numbers");
    const back = { at: at(), chat: seen.chat?.chatId };
    await press("Open Invoices chat");

    expect({
      live,
      building,
      back,
      again: seen.chat?.chatId,
    }).toStrictEqual({
      live: own,
      building: { at: "/apps/invoices?env=draft", chat: builder },
      back: { at: "/apps/invoices?env=draft", chat: own },
      again: builder,
    });
  });

  it("does the same beside a workflow: the person's own chat by its runs, its own by its canvas", async () => {
    const { at } = await opened("/workflows/intake?view=runs");
    const runs = { slot: seen.chat?.slot, labels: labels() };
    await press("Edit with Grasp");

    expect({
      runs,
      canvas: { at: at(), slot: seen.chat?.slot },
      back: control("Back to Quarterly numbers") !== undefined,
    }).toStrictEqual({
      runs: {
        slot: "chat",
        labels: [{ says: "Viewing Intake", goes: null, removable: true }],
      },
      canvas: { at: "/workflows/intake", slot: "workflow:intake" },
      back: true,
    });
  });

  it("keeps the files picked for each chat with it as the dock turns from one to the other, and sends each only its own", async () => {
    const { sent } = await opened("/apps/invoices");
    await pasted("for-the-app.csv");
    await press("Back to Quarterly numbers");
    const ownFirst = filesHere();
    await pasted("for-me.csv");
    await press("Open Invoices chat");
    const inApp = filesHere();
    await asked("Use these rows");
    const afterSend = filesHere();
    await press("Back to Quarterly numbers");

    expect({
      ownFirst,
      inApp,
      afterSend,
      ownStill: filesHere(),
      sent: sent.map(({ chatId, question }) => ({
        chatId,
        files: question.files,
      })),
    }).toStrictEqual({
      ownFirst: { shown: [], sends: [] },
      inApp: { shown: ["for-the-app.csv"], sends: ["for-the-app.csv"] },
      afterSend: { shown: [], sends: [] },
      ownStill: { shown: ["for-me.csv"], sends: ["for-me.csv"] },
      sent: [{ chatId: builder, files: ["for-the-app.csv"] }],
    });
  });

  it("never makes a chat about nothing an App's by a link: it is the person's own there, and the App keeps its own", async () => {
    setActiveChat(undefined, "chat");
    const { at } = await opened(`/apps/invoices?chat=${own}`);

    expect({
      at: at(),
      app: activeChat(invoicesSlot),
      own: activeChat("chat"),
      shown: seen.chat?.chatId,
    }).toStrictEqual({
      at: "/apps/invoices",
      app: builder,
      own,
      shown: builder,
    });
  });

  it.each([
    {
      while: "offline",
      app: "stored-offline",
      failure: new Error("Grasp can't be reached."),
      left: { chat: "chat-kept", kept: "Which are late?", fresh: "" },
    },
    {
      while: "after the chat was deleted",
      app: "stored-deleted",
      failure: agentErrors.create("agent.chat_not_found"),
      left: { chat: undefined, kept: "", fresh: "Which are late?" },
    },
    {
      while: "after it was deleted, an older one about the App holding a draft",
      app: "stored-older",
      failure: agentErrors.create("agent.chat_not_found"),
      older: "chat-older",
      left: { chat: undefined, kept: "", fresh: "Which are late?" },
    },
  ])(
    "keeps the App's chat with what wasn't sent in it as the page loads again $while, to take back from there",
    async ({ app, failure, older, left }) => {
      const slot = slotOf({ kind: "app", id: app });
      if (older !== undefined) {
        keepDraft(identity.userId, older, slot, {
          ...emptyDraft,
          text: "Something else",
        });
      }
      // As the tab kept it from before the page loaded.
      sessionStorage.setItem(`grasp.chat.slot.${slot}`, "chat-kept");
      const question: PendingQuestion = {
        chatId: "chat-kept",
        userId: identity.userId,
        text: "Which are late?",
        mentions: [],
        files: [],
        at: "2026-11-01T08:00:00.000Z",
        queues: false,
        key: "key-1",
        told: { model: "openai/gpt-5" },
        asked: "",
        owner: "",
        state: "sending",
      };
      askQuestion(question);
      settleQuestion(question, { why: "Offline.", mayPass: true });
      await opened(`/apps/${app}`, {
        forSubject: async () =>
          await Promise.resolve(older === undefined ? [] : [summaryOf(older)]),
        following: async (chatId) => {
          await Promise.resolve();
          if (chatId === "chat-kept") {
            throw failure;
          }
          return firstOf(chatId);
        },
      });
      const shown = {
        chat: seen.chat?.chatId,
        said: document
          .querySelector("article")
          ?.textContent.includes("Which are late?"),
      };
      await press("Edit");

      expect({
        shown,
        chat: seen.chat?.chatId,
        kept: draftFor(identity.userId, "chat-kept", slot).text,
        fresh: draftFor(identity.userId, undefined, slot).text,
      }).toStrictEqual({
        shown: {
          chat: "chat-kept",
          said: true,
        },
        ...left,
      });
    }
  );

  it("never asks a question that failed in one chat again in another: the same words there are a new question, with its files, for a chat of its own", async () => {
    setActiveChat(undefined, "chat");
    let refuses = true;
    const { sent, attached, go } = await opened("/apps/fresh", {
      forSubject: async () => await Promise.resolve([]),
      taking: async () => {
        await Promise.resolve();
        if (refuses) {
          refuses = false;
          throw agentErrors.create("agent.busy");
        }
      },
    });
    await asked("Use these rows");
    // The person's own next chat, with nothing asked in it yet either.
    await go("/apps/fresh?env=live");
    await act(async () => {
      seen.chat?.composer.onAttach([new File(["a,b"], "for-me.csv")]);
      await Promise.resolve();
    });
    await asked("Use these rows");
    // Back where it failed, it is still the one that failed.
    await go("/apps/fresh");
    await press("Try again");
    const [failed, mine, again] = sent;

    expect({
      asked: sent.map(({ question }) => question.text),
      sameChat: mine?.chatId === failed?.chatId,
      sameKey: mine?.question.key === failed?.question.key,
      about: mine?.question.about,
      attached,
      again: {
        chat: again?.chatId === failed?.chatId,
        key: again?.question.key === failed?.question.key,
      },
    }).toStrictEqual({
      asked: ["Use these rows", "Use these rows", "Use these rows"],
      sameChat: false,
      sameKey: false,
      about: undefined,
      attached: [{ chatId: mine?.chatId, name: "for-me.csv" }],
      again: { chat: true, key: true },
    });
  });

  it("lets go of a chat the tab kept as an App's that isn't about it, once core says so, and finds the App's own", async () => {
    const stored: ChatSubject = { kind: "app", id: "stored-unbound" };
    const other: ChatSubject = { kind: "app", id: "stored-other" };
    sessionStorage.setItem(`grasp.chat.slot.${slotOf(stored)}`, own);
    sessionStorage.setItem(`grasp.chat.slot.${slotOf(other)}`, builder);
    const looked: string[] = [];
    const { sent, go } = await opened(`/apps/${stored.id}`, {
      forSubject: async ({ id }) => {
        looked.push(id);
        return await Promise.resolve([]);
      },
    });
    const unbound = {
      chat: seen.chat?.chatId,
      kept: sessionStorage.getItem(`grasp.chat.slot.${slotOf(stored)}`),
    };
    await asked("Add a due date");
    await go(`/apps/${other.id}`);

    expect({
      unbound,
      looked,
      started: sent.map(({ chatId, question }) => ({
        new: chatId !== own,
        about: question.about,
      })),
      other: activeChat(slotOf(other)),
      mine: activeChat("chat"),
    }).toStrictEqual({
      unbound: { chat: undefined, kept: null },
      looked: [stored.id, other.id],
      started: [{ new: true, about: stored }],
      other: undefined,
      mine: own,
    });
  });

  it("shows and asks nothing in a chat the tab kept as an App's while core hasn't said what it is about, then carries on in it once core says it is the App's", async () => {
    const stored: ChatSubject = { kind: "app", id: "stored-unsure" };
    sessionStorage.setItem(`grasp.chat.slot.${slotOf(stored)}`, "chat-kept");
    const said = Promise.withResolvers<ChatUpdate>();
    const looked: string[] = [];
    const { sent } = await opened(`/apps/${stored.id}`, {
      forSubject: async ({ id }) => {
        looked.push(id);
        return await Promise.resolve([]);
      },
      following: async () => await said.promise,
    });
    await fixes(stored, "Fix the preview");
    const unsure = {
      chat: seen.chat?.chatId,
      searching: seen.chat?.finding.searching,
      labels: labels(),
      sent: sent.length,
    };
    said.resolve(emptyAbout(stored));
    await settled();

    expect({
      unsure,
      chat: seen.chat?.chatId,
      labels: labels(),
      looked,
      sent: sent.map(({ chatId, question }) => [chatId, question.text]),
    }).toStrictEqual({
      unsure: { chat: undefined, searching: true, labels: [], sent: 0 },
      chat: "chat-kept",
      labels: [{ says: "Invoices", goes: null, removable: false }],
      looked: [],
      sent: [["chat-kept", "Fix the preview"]],
    });
  });

  it("carries a question typed in the box into a kept App chat once core confirms it is the App's", async () => {
    const stored: ChatSubject = { kind: "app", id: "stored-typed" };
    sessionStorage.setItem(`grasp.chat.slot.${slotOf(stored)}`, "chat-kept");
    const said = Promise.withResolvers<ChatUpdate>();
    const { sent } = await opened(`/apps/${stored.id}`, {
      following: async () => await said.promise,
    });
    await asked("Add a due date");
    const held = sent.length;
    said.resolve(emptyAbout(stored));
    await settled();
    await settled();

    expect({
      held,
      chat: seen.chat?.chatId,
      sent: sent.map(({ chatId, question }) => [chatId, question.text]),
      left: document.querySelector('[role="textbox"]')?.textContent,
    }).toStrictEqual({
      held: 0,
      chat: "chat-kept",
      sent: [["chat-kept", "Add a due date"]],
      left: "",
    });
  });

  it("lets go of an empty chat about nothing the tab kept as an App's, and asks what was typed meanwhile in the App's own", async () => {
    const stored: ChatSubject = { kind: "app", id: "stored-empty" };
    const said = Promise.withResolvers<ChatUpdate>();
    sessionStorage.setItem(`grasp.chat.slot.${slotOf(stored)}`, "chat-empty");
    const { sent } = await opened(`/apps/${stored.id}`, {
      following: async (chatId) =>
        chatId === "chat-empty" ? await said.promise : emptyAbout(stored),
    });
    await asked("Add a due date");
    const held = sent.length;
    said.resolve(emptyAbout(null));
    await settled();
    await settled();

    expect({
      held,
      app: activeChat(slotOf(stored)),
      kept: sessionStorage.getItem(`grasp.chat.slot.${slotOf(stored)}`),
      sent: sent.map(({ chatId, question }) => [chatId, question.text]),
    }).toStrictEqual({
      held: 0,
      app: builder,
      kept: builder,
      sent: [[builder, "Add a due date"]],
    });
  });

  it("shows a saved setup as read-only history with an inert subject", async () => {
    setActiveChat(setup, "chat");
    const kept = firstOf(setup);
    await opened("/reading/ledger", {
      following: async () =>
        await Promise.resolve({
          ...kept,
          messages: [
            ...kept.messages,
            {
              id: 2,
              role: "assistant",
              text: "Scout is ready.",
              rating: { value: "❤️" },
              code: [],
              tools: [],
              end: "done",
              at: "2026-11-01T08:00:05.000Z",
            },
          ],
        }),
    });
    // Core takes no reaction in it: the one given before only shows.
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain("❤️Your reaction, Love");
    });
    expect(
      document.querySelector(
        '[aria-label="React"], [aria-label^="Remove your reaction"]'
      )
    ).toBeNull();
    const footer = document.querySelector('[data-slot="chat-footer"]');
    expect(footer?.textContent).toContain(
      "This setup has ended. Open a new chat."
    );
    expect(footer?.textContent).toContain("Scout");
    expect(footer?.querySelector("[contenteditable]")).toBeNull();
  });

  it("keeps the label the person took away gone as the dock turns to the App's chat and back, and as they look at it live", async () => {
    const { sent, go } = await opened("/apps/invoices");
    await press("Back to Quarterly numbers");
    await press("Remove Viewing Invoices");
    await press("Open Invoices chat");
    await press("Back to Quarterly numbers");
    const back = labels();
    await asked("What is due?");
    await go("/apps/invoices?env=live");

    expect({
      back,
      live: labels(),
      sent: sent.map(({ chatId, question }) => ({
        chatId,
        says: "viewing" in question,
      })),
    }).toStrictEqual({
      back: [],
      live: [],
      sent: [{ chatId: own, says: false }],
    });
  });

  it("holds an App's first question while its chat is being found, and asks it there once, never in a second chat", async () => {
    const finding = Promise.withResolvers<ChatSummary[]>();
    const { sent } = await opened(`/apps/${pageless}`, {
      forSubject: async () => await finding.promise,
    });
    await asked("Track our invoices");
    const held = sent.length;
    finding.resolve([summaryOf(builder)]);
    await settled();

    expect({
      held,
      sent: sent.map(({ chatId, question }) => [chatId, question.text]),
      left: document.querySelector('[role="textbox"]')?.textContent,
    }).toStrictEqual({
      held: 0,
      sent: [[builder, "Track our invoices"]],
      left: "",
    });
  });

  it.each([
    {
      from: "the page's own box",
      ask: async () => {
        await asked("Track our invoices");
      },
    },
    {
      from: "Fix",
      ask: async () => {
        await fixes({ kind: "app", id: pageless }, "Track our invoices");
      },
    },
  ])(
    "looks for an App's chat again on every visit, and holds what $from asks until core says, where it had none before",
    async ({ ask }) => {
      const again = Promise.withResolvers<ChatSummary[]>();
      let visits = 0;
      const { sent, go } = await opened(`/apps/${pageless}`, {
        forSubject: async () => {
          visits += 1;
          return visits === 1 ? [] : await again.promise;
        },
      });
      const first = seen.chat?.finding.searching;
      await go("/reading/ledger");
      // Meanwhile its chat is made elsewhere.
      await go(`/apps/${pageless}`);
      const back = seen.chat?.finding.searching;
      await ask();
      const held = sent.length;
      again.resolve([summaryOf(builder)]);
      await settled();
      await settled();

      expect({
        first,
        back,
        held,
        visits,
        sent: sent.map(({ chatId, question }) => [chatId, question.text]),
      }).toStrictEqual({
        first: false,
        back: true,
        held: 0,
        visits: 2,
        sent: [[builder, "Track our invoices"]],
      });
    }
  );

  it.each([
    { first: "page", other: "dock" },
    { first: "dock", other: "page" },
  ] as const)(
    "sends a question that failed from the $first's box again from the thread as the same one, in the same chat, neither box filled with it",
    async ({ first, other }) => {
      let refuses = true;
      const { sent } = await opened(`/apps/${pageless}`, {
        forSubject: async () => await Promise.resolve([]),
        taking: async () => {
          await Promise.resolve();
          if (refuses) {
            refuses = false;
            throw agentErrors.create("agent.busy");
          }
        },
      });
      await act(async () => {
        const box = boxes()[first];
        if (box !== undefined) {
          typeInPrompt(box, "Track our invoices");
        }
        await Promise.resolve();
      });
      await sendIn(first);
      const filled = [first, other].map((each) => boxes()[each]?.textContent);
      await press("Try again");
      const [failed, again] = sent;

      expect({
        filled,
        asked: sent.map(({ question }) => question.text),
        sameChat: again?.chatId === failed?.chatId,
        sameKey: again?.question.key === failed?.question.key,
      }).toStrictEqual({
        filled: ["", ""],
        asked: ["Track our invoices", "Track our invoices"],
        sameChat: true,
        sameKey: true,
      });
    }
  );

  it("starts an App's chat with its held question where core has none, and says why where core can't say, keeping the question to send again", async () => {
    let refuses = true;
    const { sent } = await opened(`/apps/${pageless}`, {
      forSubject: async () => {
        await Promise.resolve();
        if (refuses) {
          throw agentErrors.create("agent.busy");
        }
        return [];
      },
    });
    await asked("Track our invoices");
    const refused = {
      sent: sent.length,
      kept: document.querySelector('[role="textbox"]')?.textContent,
    };
    refuses = false;
    await press("Try again");
    await act(async () => {
      document
        .querySelector('[role="textbox"]')
        ?.closest("form")
        ?.requestSubmit();
      await Promise.resolve();
    });
    await settled();

    expect({
      refused,
      sent: sent.map(({ question }) => [question.text, question.about]),
    }).toStrictEqual({
      refused: { sent: 0, kept: "Track our invoices" },
      sent: [["Track our invoices", { kind: "app", id: pageless }]],
    });
  });

  it("asks what the page asks for in the App's chat after the question on its way, each once however often it is pressed", async () => {
    const onItsWay = Promise.withResolvers<boolean>();
    const { sent } = await opened("/apps/invoices", {
      taking: async () => {
        await onItsWay.promise;
      },
    });
    await asked("Add a due date");
    await fixes(invoices, "Fix the preview");
    await fixes(invoices, "Fix the preview");
    await fixes(invoices, "Fix the check");
    const meanwhile = sent.map(({ question }) => question.text);
    onItsWay.resolve(true);
    await settled();
    await settled();

    expect({
      meanwhile,
      sent: sent.map(({ chatId, question }) => [chatId, question.text]),
    }).toStrictEqual({
      meanwhile: ["Add a due date"],
      sent: [
        [builder, "Add a due date"],
        [builder, "Fix the preview"],
        [builder, "Fix the check"],
      ],
    });
  });

  it("leads back to what the person typed for a new chat of their own, and nowhere while there is nothing to go back to", async () => {
    setActiveChat(undefined, "chat");
    await opened("/apps/invoices");
    const nothing = control("Back to your chat") !== undefined;
    act(() => {
      keepDraft(identity.userId, undefined, "chat", {
        text: "A letter to",
        mentions: [],
      });
    });
    await press("Back to your chat");

    expect({
      nothing,
      slot: seen.chat?.slot,
      box: document.querySelector('[role="textbox"]')?.textContent,
    }).toStrictEqual({ nothing: false, slot: "chat", box: "A letter to" });
  });

  it("opens no chat with a Soul over the page the person went to while core looked for it", async () => {
    const { promise, resolve } = Promise.withResolvers<ChatSummary[]>();
    const { at, go } = await opened("/door", {
      forSubject: async () => await promise,
    });
    await press("Chat");
    await go("/apps/invoices");
    const there = at();
    resolve([summaryOf(own)]);
    await settled();
    expect({ there, after: at() }).toStrictEqual({
      there: "/apps/invoices",
      after: "/apps/invoices",
    });
  });

  it("leads back to a new chat of their own that holds only a file", async () => {
    setActiveChat(undefined, "chat");
    const { go } = await opened("/apps/invoices?env=live");
    await act(async () => {
      seen.chat?.composer.onAttach([new File(["a,b"], "for-me.csv")]);
      await Promise.resolve();
    });
    await go("/apps/invoices");
    const inApp = seen.box?.files.length;
    await press("Back to your chat");

    expect({
      inApp,
      slot: seen.chat?.slot,
      files: seen.box?.files.map(({ name }) => name),
    }).toStrictEqual({ inApp: 0, slot: "chat", files: ["for-me.csv"] });
  });
});
