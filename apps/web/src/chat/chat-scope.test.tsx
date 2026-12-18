// @vitest-environment happy-dom
import type { App } from "@grasp-os/shared/apps";
import type {
  ChatListUpdate,
  ChatQuestion,
  ChatSummary,
  ChatUpdate,
} from "@grasp-os/shared/chat";
import { appIdSchema } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import type { ChatSubject } from "@grasp-os/shared/subject";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  getRouteApi,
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

import { validateWorkspaceSearch } from "../apps/workspace-search.ts";
import { loadFromCore } from "../load-from-core.tsx";
import { withSessionOn } from "../test-core.ts";
import { wordsOf } from "../test-words.ts";
import { workflowSearchOf } from "../workflows/page-search.ts";
import { activeChat, forgetActiveChats, setActiveChat } from "./active-chat.ts";
import { openChat, resetChatLayout } from "./chat-layout.ts";
import { LoadedChatPage } from "./chat-page.tsx";
import { ChatPanel } from "./chat-panel.tsx";
import { slotOf } from "./chat-subject.ts";
import { forgetDrafts } from "./drafts.ts";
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
// back; a file picked for one chat sent in another; and a link that makes
// a chat about nothing an App's.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// Loads once a chat is shown: fetched before any test's time runs.
await import("./thread.tsx");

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

/** The person's chats: their own, about nothing, and the one about the App. */
const own = "chat-own";
const builder = "chat-builder";

const titles: Record<string, string> = {
  [own]: "Quarterly numbers",
  [builder]: "Invoice desk",
};

const summaryOf = (id: string): ChatSummary => ({
  id,
  title: titles[id] ?? id,
  createdAt: "2026-11-01T08:00:00.000Z",
  lastAt: "2026-11-01T08:00:00.000Z",
  running: false,
  waiting: false,
  unread: false,
  make: null,
  madeAgentId: null,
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
  process: null,
  createdAt: "2026-10-01T09:00:00.000Z",
});

/** Core's word on chat `id`, with `question` new in it: what it is about. */
const updateOf = (
  id: string,
  at: number,
  question: ChatQuestion
): ChatUpdate => ({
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
  worked: [],
  binding: {
    about: id === builder ? invoices : null,
    mode: "default",
    plan: null,
  },
});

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
const seen: { chat?: GlobalChat } = {};

const Probe = () => {
  const chat = useGlobalChat();
  useEffect(() => {
    seen.chat = chat;
  });
  return null;
};

const appRoute = getRouteApi("/_shell/apps/$app");
const usedRoute = getRouteApi("/_shell/agents/$agent");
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
  return <ChatPanel />;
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
  const { agent: app } = usedRoute.useParams();
  useChatPage({ kind: "app", id: app }, app, "reading");
  return <ChatPanel />;
};

const ChatsPage = () => {
  const { chatId } = chatRoute.useParams();
  return (
    <LoadedChatPage chatId={chatId} page={chatRoute.useLoaderData().page} />
  );
};

/** The app at `address`, and the questions core was sent. */
const opened = async (address: string) => {
  const sent: { chatId: string; question: ChatQuestion }[] = [];
  /** Who follows each chat, and hears of each question core took in it. */
  const follows = new Map<string, (update: ChatUpdate) => void>();
  const chats = {
    markRead: async () => await Promise.resolve(0),
    offered: async () =>
      await Promise.resolve({ models: ["openai/gpt-5"], efforts: {} }),
    agents: async () => await Promise.resolve([]),
    listForSubject: async () => await Promise.resolve([summaryOf(builder)]),
    watchList: async (onUpdate: (update: ChatListUpdate) => void) => {
      onUpdate({
        kind: "first",
        chats: [summaryOf(own), summaryOf(builder)],
        archived: 0,
        searchComplete: true,
      });
      return await Promise.withResolvers<never>().promise;
    },
    attachFile: async (_chatId: string, file: { name: string }) =>
      await Promise.resolve({ id: file.name, name: file.name, type: "csv" }),
    send: async (chatId: string, question: ChatQuestion) => {
      sent.push({ chatId, question });
      await Promise.resolve();
      follows.get(chatId)?.(updateOf(chatId, sent.length + 1, question));
    },
    summary: async (id: string) => await Promise.resolve(summaryOf(id)),
    watch: async (
      chatId: string,
      _after: number | null,
      onUpdate: (update: ChatUpdate) => void
    ) => {
      follows.set(chatId, onUpdate);
      onUpdate(updateOf(chatId, 1, { text: "Hello", model: "openai/gpt-5" }));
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
    }),
  };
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
          path: "/agents/$agent",
          component: UsedPage,
        }),
        createRoute({
          getParentRoute: () => shell,
          path: "/chats/$chatId",
          loader: ({ params: { chatId } }) => ({
            page: loadFromCore(
              // SAFETY: a stand-in for the parts of core's API the page reads.
              // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
              core as never,
              async (session) => await session.chats.summary(String(chatId))
            ),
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
  sends: seen.chat?.composer.inlineFiles.map(({ file }) => file.name),
});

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
          goes: `/apps/invoices?chat=${builder}`,
          removable: false,
        },
      ],
      at: "/apps/invoices",
      inItsApp: [{ says: "Invoices", goes: null, removable: false }],
    });
  });

  it("says what the person has open with each question of their own chat, until they take its label away: then none does, until they open another App", async () => {
    const { sent, go } = await opened("/agents/invoices");
    const open = labels();
    await asked("Who owes us?");
    await press("Remove Viewing invoices");
    const without = labels();
    await asked("And who paid?");
    await go("/agents/ledger");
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
      building: { at: "/apps/invoices", chat: builder },
      back: { at: "/apps/invoices", chat: own },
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
});
