// @vitest-environment happy-dom

import { agentErrors } from "@grasp-os/shared/agent";
import { chatListPage } from "@grasp-os/shared/chat";
import type {
  ChatQuestion,
  ChatSummary,
  ChatListUpdate,
  ChatMessage,
  ChatQueued,
  ChatStop,
  ChatUpdate,
  ChatWaits,
} from "@grasp-os/shared/chat";
import type { ChatAsked } from "@grasp-os/shared/chat-asks";
import { chatFilesPerQuestionMax } from "@grasp-os/shared/chat-files";
import type { ChatFileInput } from "@grasp-os/shared/chat-files";
import type { ChatHeldStep } from "@grasp-os/shared/chat-held";
import type {
  ChatBuild,
  ChatPlanApproval,
  ChatPlanned,
} from "@grasp-os/shared/chat-plans";
import {
  authErrors,
  internalErrors,
  requestErrors,
} from "@grasp-os/shared/errors";
import { modelErrors } from "@grasp-os/shared/models";
import type { ModelEfforts } from "@grasp-os/shared/models";
import type { Identity } from "@grasp-os/shared/rpc";
import { teammateErrors, teammateIdSchema } from "@grasp-os/shared/teammates";
import type { Public as Soul } from "@grasp-os/shared/teammates";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { toast, Toaster } from "@grasp-os/ui/components/toast";
import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import * as stylex from "@stylexjs/stylex";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  getRouteApi,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act, StrictMode, useEffect, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { CoreTimeoutError } from "../core/core.ts";
import { loadFromCore } from "../core/load-from-core.tsx";
import { droppedUnder, withSessionOn } from "../testing/test-core.ts";
import { jpegOf, stubDrawing } from "../testing/test-pictures.ts";
import { wordsOf } from "../testing/test-words.ts";
import { activeChat, forgetActiveChats, setActiveChat } from "./active-chat.ts";
import {
  closeChat,
  expandChat,
  openChat,
  useChatLayout,
} from "./chat-layout.ts";
import { LoadedChatPage } from "./chat-page.tsx";
import { ChatPanel } from "./chat-panel.tsx";
import { openedStarting, startOf, starting } from "./chat-starts.ts";
import { newAppSlot, slotOf } from "./chat-subject.ts";
import { forgetKeptViews } from "./chat-watch.ts";
import { draftFor, draftKeyOf, forgetDrafts } from "./composer/drafts.ts";
import {
  forgetChatQuestions,
  forgetQuestions,
  questionsIn,
  restoreQuestions,
} from "./composer/pending-question.ts";
import { useBoxDraft } from "./composer/use-ask.ts";
import {
  askOfferOf,
  GlobalChatProvider,
  useAskInChat,
  useGlobalChat,
} from "./global-chat.tsx";
import type { GlobalChat } from "./global-chat.tsx";
import { typeInPrompt } from "./test-typing.ts";

// A chat's own page, read as its route reads it, against core's chats
// faked at the session: only the address's chat shows there and is asked
// in, whatever selected another chat meanwhile; what is typed for one chat
// never stays for the next; and a read that failed says why, with Try
// again, rather than a chat to ask in.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The thread's code (Markdown, maths, highlighting), which loads once a chat is
// shown (chat-body.tsx): its first load in a test worker takes seconds, far
// longer on a loaded runner. Fetched while this file loads, before any hook or
// test runs, so none of the time one is given goes to it, however busy the
// machine is.
await import("./thread/thread.tsx");
// The form of a Soul's questions, for the same reason.
await import("./composer/asked-questions-card.tsx");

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

/** A Soul of the person's. */
const ada: Soul = {
  teammateId: teammateIdSchema.parse("tm_0b5d2bd2-7b07-402d-8000-000000000001"),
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

/** What a chat with that Soul is bound to. */
const withAda: ChatUpdate["binding"] = {
  about: { kind: "teammate", id: ada.teammateId },
  mode: "default",
  plan: null,
};

const csvFile = (name: string) => new File(["a,b"], name);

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
  ask?: ReturnType<typeof useAskInChat>;
} = {};

const Probe = () => {
  const chat = useGlobalChat();
  const draft = useBoxDraft(chat.composer);
  const ask = useAskInChat();
  useEffect(() => {
    seen.chat = chat;
    seen.box = draft;
    seen.ask = ask;
  });
  return null;
};

/**
 * The chat beside another page as it first stood on screen, closed and then
 * open: whether its thread was drawn by then.
 */
const dock: {
  drawn: { open: boolean; thread: boolean }[];
  /** Has the person open it the moment the page is there. */
  opensAtOnce: boolean;
} = { drawn: [], opensAtOnce: false };

/** Another page with the chat beside it. */
const PageBeside = () => {
  const { open } = useChatLayout();
  useLayoutEffect(() => {
    dock.drawn.push({
      open,
      thread: document.querySelector('[role="log"]') !== null,
    });
    if (dock.opensAtOnce) {
      openChat("docked");
    }
  }, [open]);
  return <ChatPanel />;
};

/** The chat's route as the app names it, which the page under test stands in for. */
const chatRoute = getRouteApi("/_shell/chats/$chatId");

/** The route's page, with the probe beside it. */
const Page = () => {
  const { chatId } = chatRoute.useParams();
  return (
    <>
      <Probe />
      <LoadedChatPage chatId={chatId} page={chatRoute.useLoaderData().page} />
    </>
  );
};

const summaryOf = (id: string): ChatSummary => ({
  id,
  title: `Chat ${id}`,
  createdAt: "2026-11-01T08:00:00.000Z",
  lastAt: "2026-11-01T08:00:00.000Z",
  running: false,
  waiting: false,
  unread: false,
  make: null,
  madeAgentId: null,
  archived: false,
  about: null,
  planMode: false,
});

/** How the chat is laid out beside a page (chat-layout.ts), as this browser keeps it. */
const chatLaidOut = () => {
  const kept = localStorage.getItem("grasp.chat.layout") ?? "";
  return {
    open: kept.includes('"open":true'),
    expanded: kept.includes('"expanded":true'),
  };
};

/** What core's watch sends of a chat whose agent proposed `plan`, in message `id`. */
const holding = (id: number, plan: ChatPlanned): ChatUpdate => ({
  messages: [
    {
      id,
      role: "assistant",
      text: "",
      code: [],
      tools: [],
      end: "done",
      at: "2026-11-01T08:01:00.000Z",
      planned: plan,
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

/**
 * The page at `/chats/<first>`, against a fake core whose summary read
 * ends as `summary` does: its router, to go to another chat's page, and
 * what was asked of core.
 */
const opened = async (
  first: string,
  summary: (id: string) => Promise<ChatSummary> = async (id) =>
    await Promise.resolve(summaryOf(id)),
  /** How core's watch of a chat goes: it never ends, and sends nothing by default. */
  watch: (
    chatId: string,
    after: number | null,
    onUpdate: (update: ChatUpdate) => void
  ) => Promise<never> = async () =>
    await Promise.withResolvers<never>().promise,
  /** How core takes a question, once it is asked: at once by default. */
  taking: () => Promise<void> = async () => {
    await Promise.resolve();
  },
  /**
   * How each attaching of a file goes, in turn, before they all go
   * through: a failure throws after core took it, its answer lost.
   */
  attaches: (Error | undefined)[] = [],
  suggestedSkill = async (_id: string): Promise<string | null> =>
    await Promise.resolve(null),
  /** Overrides for the models offered and reading the Soul the chat is with. */
  more?: {
    models?: readonly string[];
    efforts?: Record<string, ModelEfforts>;
    soul?: () => Promise<Soul>;
    onAttach?: (fileId: string) => void;
    removeFile?: (chatId: string, fileId: string) => Promise<void>;
    /** Shown as React does while the page is built: every effect twice. */
    strict?: true;
  }
) => {
  const asked: string[] = [];
  /** The key each attaching of a file went with, in turn. */
  const attachedWith: (string | undefined)[] = [];
  /** How many bytes each file went with. */
  const attachedBytes: number[] = [];
  /** The file IDs removed from the chat, in turn. */
  const removedFiles: string[] = [];
  /** The files each question sent names. */
  const named: string[][] = [];
  /** Each question sent, as core gets it. */
  const questions: ChatQuestion[] = [];
  const rename = vi.fn<(id: string, title: string) => Promise<void>>();
  /** Core's push of the person's list, once the page follows it. */
  let pushList: ((update: ChatListUpdate) => void) | undefined;
  const markRead = vi
    .fn<(id: string, upTo?: number) => Promise<number>>()
    .mockResolvedValue(0);
  const chats = {
    markRead,
    rename,
    offered: async () =>
      await Promise.resolve({
        models: more?.models ?? ["openai/gpt-5", "openai/gpt-5-mini"],
        efforts: more?.efforts ?? {},
      }),
    watchList: async (onUpdate: (update: ChatListUpdate) => void) => {
      pushList = onUpdate;
      onUpdate({
        kind: "first",
        chats: [summaryOf(first)],
        archived: 0,
        searchComplete: true,
      });
      return await Promise.withResolvers<never>().promise;
    },
    agents: async () => await Promise.resolve([]),
    attachFile: async (_chatId: string, file: ChatFileInput, key?: string) => {
      attachedWith.push(key);
      attachedBytes.push(file.bytes.byteLength);
      const id = `file-${attachedWith.length}`;
      const failure = attaches.shift();
      if (failure !== undefined) {
        throw failure;
      }
      more?.onAttach?.(id);
      return await Promise.resolve({ id, name: file.name, type: "csv" });
    },
    removeFile: async (chatId: string, fileId: string) => {
      removedFiles.push(fileId);
      await more?.removeFile?.(chatId, fileId);
    },
    send: async (chatId: string, question: ChatQuestion) => {
      asked.push(`send ${chatId} ${question.text}`);
      named.push(question.files ?? []);
      questions.push(question);
      await taking();
    },
    cancel: async (chatId: string) => {
      asked.push(`cancel ${chatId}`);
      return await Promise.resolve(true);
    },
    decideWebSearch: async (chatId: string, id: string, approve: boolean) => {
      asked.push(`search ${chatId} ${id} ${approve}`);
      await Promise.resolve();
    },
    decideRoutine: async (
      chatId: string,
      id: string,
      approve: boolean,
      timeZone: string
    ) => {
      asked.push(`routine ${chatId} ${id} ${approve} ${timeZone}`);
      await taking();
    },
    sendNow: async (chatId: string) => {
      asked.push(`sendNow ${chatId}`);
      await Promise.resolve();
    },
    continueTurn: async (
      chatId: string,
      model: Pick<ChatQuestion, "model" | "effort">
    ) => {
      asked.push(
        `continueTurn ${chatId} ${model.model}${model.effort === undefined ? "" : ` ${model.effort}`}`
      );
      await Promise.resolve();
    },
    setMode: async (chatId: string, mode: string) => {
      asked.push(`setMode ${chatId} ${mode}`);
      await Promise.resolve();
    },
    approvePlan: async (
      chatId: string,
      { plan, revision }: ChatPlanApproval
    ) => {
      asked.push(`approvePlan ${chatId} ${plan} ${revision}`);
      await Promise.resolve();
    },
    // The agent has every plan here already.
    build: async (chatId: string, { plan }: ChatBuild) => {
      asked.push(`build ${chatId} ${plan}`);
      await Promise.resolve();
      throw agentErrors.create("agent.plan_not_found");
    },
    askAgain: async (
      chatId: string,
      { model }: Pick<ChatQuestion, "model" | "effort">
    ) => {
      asked.push(`askAgain ${chatId} ${model}`);
      await Promise.resolve();
    },
    watch,
    summary,
  };
  const core = {
    withSession: withSessionOn({
      chats,
      skills: { suggestedSkill },
      teammates: {
        get: more?.soul ?? (async () => await Promise.resolve(ada)),
      },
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
          <Outlet />
        </GlobalChatProvider>
      </SidebarProvider>
    ),
  });
  const page = createRoute({
    getParentRoute: () => shell,
    path: "/chats/$chatId",
    // As the chat's route reads it (routes/_shell.chats.$chatId.tsx).
    loader: ({ params: { chatId } }) => ({
      page: loadFromCore(
        // SAFETY: a stand-in for the parts of core's API the page reads.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        core as never,
        async (session) => await session.chats.summary(chatId)
      ),
    }),
    component: () => <Page />,
  });
  const apps = createRoute({
    getParentRoute: () => shell,
    path: "/apps",
    component: PageBeside,
  });
  const app = createRoute({
    getParentRoute: () => shell,
    path: "/apps/$app",
    component: () => null,
  });
  const newApp = createRoute({
    getParentRoute: () => shell,
    path: "/apps/new",
    component: () => null,
  });
  const router = createRouter({
    routeTree: rootRoute.addChildren([
      shell.addChildren([page, apps, app, newApp]),
    ]),
    history: createMemoryHistory({ initialEntries: [`/chats/${first}`] }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    const shown = (
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
        <Toaster />
      </I18nProvider>
    );
    root.render(
      more?.strict === true ? <StrictMode>{shown}</StrictMode> : shown
    );
    await router.load();
  });
  await settled();
  /** The list's first page again, as after a dropped connection. */
  const listAgain = (firstPage: ChatSummary[]) => {
    act(() => {
      pushList?.({
        kind: "first",
        chats: firstPage,
        archived: 0,
        searchComplete: true,
      });
    });
  };
  /** Core pushes `chats` changed in the person's list. */
  const listChanged = (...changed: ChatSummary[]) => {
    act(() => {
      pushList?.({
        kind: "changed",
        chats: changed,
        removed: [],
        archived: 0,
        searchComplete: true,
      });
    });
  };
  const removed = (id: string) => {
    act(() => {
      pushList?.({
        kind: "changed",
        chats: [],
        removed: [id],
        archived: 0,
        searchComplete: true,
      });
    });
  };
  return {
    asked,
    attachedWith,
    attachedBytes,
    removedFiles,
    named,
    questions,
    rename,
    router,
    listChanged,
    listAgain,
    markRead,
    removed,
  };
};

/** How often the page says that a sign-in didn't finish at the service. */
const unfinished = (): number =>
  document.body.textContent.split(
    "This didn't finish at the service, so nothing changed."
  ).length - 1;

/** The box to ask in, if the page has one. */
const box = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[role="textbox"]');

const typed = async (text: string): Promise<void> => {
  await act(async () => {
    const into = box();
    if (into === null) {
      throw new Error("No box to ask in");
    }
    typeInPrompt(into, text);
    await Promise.resolve();
  });
};

/** What the thread offers to do about a question that wasn't sent. */
const waysOn = (): string[] =>
  [...document.querySelectorAll("article button")]
    .map((button) => wordsOf(button))
    .filter((name) => ["Try again", "Edit"].includes(name));

/** What the page's live regions say: UI SDK's pair, which Damsko's `announce` speaks through. */
const spoken = (): string[] =>
  [...document.querySelectorAll("[data-ui-sdk-announcer]")].map((region) =>
    region.textContent.trim()
  );

/** What the browser's storage holds, by key. */
const keptNow = (): [string, string][] =>
  Array.from({ length: localStorage.length }, (_, index) => {
    const key = localStorage.key(index) ?? "";
    return [key, localStorage.getItem(key) ?? ""];
  });

/** Loads the page anew, as far as what wasn't sent goes: it has what the browser stored alone. */
const reloaded = (): void => {
  const stored = keptNow();
  act(() => {
    forgetQuestions();
  });
  for (const [key, value] of stored) {
    localStorage.setItem(key, value);
  }
  act(() => {
    restoreQuestions(identity.userId);
  });
};

/** Pastes `file` into the box. */
const pasted = async (file: File): Promise<void> => {
  await act(async () => {
    const data = new DataTransfer();
    data.items.add(file);
    box()?.dispatchEvent(
      new ClipboardEvent("paste", {
        bubbles: true,
        cancelable: true,
        clipboardData: data,
      })
    );
    await Promise.resolve();
  });
};

/** Takes back all that is typed, as a person deletes it. */
const cleared = async (): Promise<void> => {
  await act(async () => {
    const into = box();
    if (into === null) {
      throw new Error("No box to ask in");
    }
    into.replaceChildren();
    typeInPrompt(into, "");
    await Promise.resolve();
  });
};

const sent = async (): Promise<void> => {
  await act(async () => {
    box()?.closest("form")?.requestSubmit();
    await Promise.resolve();
  });
  await settled();
};

/** A button by its name. */
const buttonNamed = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => wordsOf(each) === name
  );

/** The box's model selector button, while it is shown. */
const modelButton = (): HTMLButtonElement | undefined =>
  [...(box()?.closest("form")?.querySelectorAll("button") ?? [])].find((each) =>
    (each.getAttribute("aria-label") ?? "").startsWith("Model: ")
  );

/**
 * A watch that sends the chat as an answer is written, a question queued
 * behind it, then holds.
 */
/** Each row of the thread holding `words`, as it reads. */
const drawn = (words = "Spain?") =>
  [...document.querySelectorAll("article")]
    .filter((row) => row.textContent.includes(words))
    .map((row) => wordsOf(row));

/** The first row of the thread holding `words`, itself. */
const rowOf = (words: string) =>
  [...document.querySelectorAll("article")].find((row) =>
    row.textContent.includes(words)
  );

/**
 * Whether `words` show only on a hover or focus: in a message's footer,
 * which a pointer device shows only then (Damsko's MessageFooter).
 */
const hoverOnly = (words: string): boolean =>
  [...document.querySelectorAll('[data-slot="message-footer"]')].some((foot) =>
    foot.textContent.includes(words)
  );

/** Grasp answering France?, with `queued` behind it, as core sends it. */
const answering = (queued: ChatQueued[]): ChatUpdate => ({
  messages: [
    {
      id: 1,
      role: "user",
      text: "France?",
      at: "2026-11-01T08:00:00.000Z",
    },
  ],
  partial: {
    from: 0,
    text: "Paris",
    code: [],
    tools: [],
    reasoning: { from: 0, text: "" },
  },
  running: true,
  queued,
  stopped: null,
  cutOff: false,
  checking: false,
  waiting: null,
  worked: [],
  provenance: { sources: [] },
});

const answeringWithQueued = async (
  _chatId: string,
  _after: number | null,
  onUpdate: (update: ChatUpdate) => void
): Promise<never> => {
  await Promise.resolve();
  onUpdate({
    messages: [
      {
        id: 1,
        role: "user",
        text: "France?",
        at: "2026-11-01T08:00:00.000Z",
      },
    ],
    partial: {
      from: 0,
      text: "Paris",
      code: [],
      tools: [],
      reasoning: { from: 0, text: "" },
    },
    running: true,
    queued: [{ id: "7", text: "Germany?" }],
    stopped: null,
    cutOff: false,
    checking: false,
    waiting: null,
    worked: [],
    provenance: { sources: [] },
  });
  return await Promise.withResolvers<never>().promise;
};

/** A button by its accessible name, its words or its label. */
const buttonLabelled = (name: string): HTMLButtonElement | undefined =>
  [...document.querySelectorAll("button")].find(
    (each) => each.getAttribute("aria-label") === name || wordsOf(each) === name
  );

/**
 * The chat page head's title: renamed where it stands once it is the
 * head's own (title-edit.tsx), else only shown.
 */
const headTitle = () => {
  const own = document.querySelector('header [data-slot="title-edit"]');
  const shown = own ?? document.querySelector("header");
  return {
    renamable: own !== null,
    words: shown === null ? undefined : wordsOf(shown),
  };
};

const press = async (control: HTMLElement | undefined) => {
  if (control === undefined) {
    throw new Error("Missing chat control");
  }
  await act(async () => {
    control.click();
    await Promise.resolve();
  });
  await settled();
};

const renameField = () =>
  document.querySelector<HTMLInputElement>('header input[aria-label="Rename"]');

const renameFromMenu = async (title: string) => {
  await press(buttonLabelled("More for this chat"));
  await press(
    [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
      (item) => wordsOf(item) === "Rename"
    )
  );
  const field = renameField();
  if (field === null) {
    throw new Error("Missing rename field");
  }
  const openedWith = { title: field.value, limit: field.maxLength };
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(field, title);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
  await act(async () => {
    field.dispatchEvent(
      new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
    );
    await Promise.resolve();
  });
  await settled();
  return openedWith;
};

/** Whether the box offers Stop, and Send, and shows Grasp working. */
const offered = () => ({
  stop: buttonLabelled("Stop") !== undefined,
  send: buttonLabelled("Send") !== undefined,
  working: document.querySelector('form[data-status="streaming"]') !== null,
});

/** The thread's Try again, under why its turn stopped: not another failure's on the page. */
const againUnderStop = (): HTMLButtonElement | undefined =>
  [...document.querySelectorAll('[data-slot="chat-note"]')]
    .flatMap((note) => [
      ...(note.parentElement?.querySelectorAll("button") ?? []),
    ])
    .find((each) => wordsOf(each) === "Try again");

/** A question or an answer of a chat, by its ID. */
const message = (id: number, role: "user" | "assistant"): ChatMessage =>
  role === "user"
    ? { id, role, text: `Question ${id}`, at: "2026-11-01T08:00:00.000Z" }
    : {
        id,
        role,
        text: `Answer ${id}`,
        code: [],
        tools: [],
        end: "done",
        at: "2026-11-01T08:01:00.000Z",
      };

/** A log with a second turn taller than the viewport, starting 400px down. */
const tallThread = () => {
  const style = document.createElement("style");
  style.textContent = '[role="log"] { scroll-padding-top: 16px; }';
  document.body.append(style);
  vi.spyOn(HTMLElement.prototype, "scrollHeight", "get").mockReturnValue(1600);
  vi.spyOn(HTMLElement.prototype, "clientHeight", "get").mockReturnValue(600);
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function bounds(this: HTMLElement) {
      const log = this.closest('[role="log"]');
      if (this.dataset.messageId === undefined || log === null) {
        return new DOMRect(0, 0, 600, 600);
      }
      let top = 0;
      if (this.textContent.includes("Question 5")) {
        top = 800;
      } else if (this.textContent.includes("Question 3")) {
        top = 400;
      }
      return new DOMRect(0, top - log.scrollTop, 600, 60);
    }
  );
};

const threadLog = () => {
  const log = document.querySelector<HTMLElement>('[role="log"]');
  if (log === null) {
    throw new Error("Missing message log");
  }
  return log;
};

const measureThread = () => {
  // Let the browser finish measuring the opening and the restored row.
  vi.stubGlobal(
    "ResizeObserver",
    class extends ResizeObserver {
      constructor(heard: ResizeObserverCallback) {
        super(heard);
        this.observe = (target) => {
          if (target.closest('[role="log"]') !== null) {
            queueMicrotask(() => {
              heard([], this);
            });
          }
        };
      }
    }
  );
};

const scrollThread = async (top: number) => {
  const log = threadLog();
  await act(async () => {
    log.dispatchEvent(new WheelEvent("wheel", { deltaY: -120 }));
    log.scrollTop = top;
    log.dispatchEvent(new Event("scroll"));
    const frame = Promise.withResolvers<number>();
    requestAnimationFrame(frame.resolve);
    await frame.promise;
  });
  expect(log.scrollTop).toBe(top);
};

/** Asks `question` from further up the chat. */
const askFromFurtherUp = async (question: string) => {
  await scrollThread(32);
  await typed(question);
  await sent();
};

/** The log at its end: 1600 down, less the 600 in view. */
const atEnd = async () => {
  await settled();
  expect(threadLog().scrollTop).toBe(1000);
};

/** One watch across the chat page and the dock on Apps. */
const followedThread = async (
  chatId: string,
  initial: "running" | "answered" | "backlog"
) => {
  tallThread();
  const update: ChatUpdate = {
    messages: [message(4, "assistant")],
    partial: null,
    running: false,
    stopped: null,
    cutOff: false,
    checking: false,
    waiting: null,
  };
  const first = [
    message(1, "user"),
    message(2, "assistant"),
    message(3, "user"),
  ];
  if (initial === "answered") {
    first.push(message(4, "assistant"));
  }
  const watching = Promise.withResolvers<(next: ChatUpdate) => void>();
  const { router, markRead } = await opened(
    chatId,
    undefined,
    async (_id, _after, onUpdate) => {
      watching.resolve(onUpdate);
      onUpdate({
        ...update,
        messages: first,
        seenUpTo: 2,
        running: initial === "running",
        more: initial === "backlog",
      });
      return await Promise.withResolvers<never>().promise;
    }
  );
  const push = await watching.promise;
  return {
    markRead,
    answer: async () => {
      await act(async () => {
        push(update);
        await Promise.resolve();
      });
      await settled();
    },
    /** Core's copy of a question and its answer; `key` is the one it was sent with, when sent here. */
    turn: async (questionId: number, answerId: number, key?: string) => {
      await act(async () => {
        push({
          ...update,
          messages: [
            {
              ...message(questionId, "user"),
              ...(key === undefined ? {} : { key }),
            },
            message(answerId, "assistant"),
          ],
        });
        await Promise.resolve();
      });
      await settled();
    },
    leave: async () => {
      await act(async () => {
        await router.navigate({ to: "/apps" });
      });
      await settled();
    },
    back: async () => {
      await act(async () => {
        await router.navigate({ to: "/chats/$chatId", params: { chatId } });
      });
      await settled();
    },
  };
};

/**
 * A watch that sends France? and an answer that ended as `reply` says,
 * the turn cut off or not as core says (`cutOff`), with why core stopped
 * it (`stopped`), then holds.
 */
const endedAs =
  (
    reply: Partial<ChatMessage>,
    cutOff: boolean,
    stopped: ChatStop | null = null
  ) =>
  async (
    _chatId: string,
    _after: number | null,
    onUpdate: (update: ChatUpdate) => void
  ): Promise<never> => {
    await Promise.resolve();
    onUpdate({
      messages: [
        {
          id: 1,
          role: "user",
          text: "France?",
          at: "2026-11-01T08:00:00.000Z",
        },
        // SAFETY: an answer as core sends it, ended as the test says.
        // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
        {
          id: 2,
          role: "assistant",
          text: "",
          code: [],
          tools: [],
          end: "done",
          at: "2026-11-01T08:01:00.000Z",
          ...reply,
        } as ChatMessage,
      ],
      partial: null,
      running: false,
      stopped,
      cutOff,
      checking: false,
      waiting: null,
      worked: [],
      // What waits, read: nothing.
      waits: { at: 1, waiting: [], more: {}, refused: [] },
    });
    return await Promise.withResolvers<never>().promise;
  };

/**
 * What the thread says of how the chat's last answer ended, and the ways
 * on it offers there, by their names.
 */
const endingShown = async () => {
  await vi.waitFor(async () => {
    await settled();
    expect(document.querySelector("article")).not.toBeNull();
  });
  const answer = [...document.querySelectorAll("article")].at(-1);
  return {
    said: [...(answer?.querySelectorAll('[role="alert"]') ?? [])].map((alert) =>
      wordsOf(alert)
    ),
    ways: [...(answer?.querySelectorAll("button") ?? [])]
      .map((button) => button.getAttribute("aria-label") ?? wordsOf(button))
      .filter((name) => ["Continue", "Try again", "Ask again"].includes(name)),
  };
};

/** Whether the page shows the thread's skeleton, and which questions it shows. */
const shows = () => ({
  skeleton: document.querySelector('[data-slot="message-skeleton"]') !== null,
  questions: ["Question 1", "Question 3"].filter((words) =>
    document.body.textContent.includes(words)
  ),
});

const suggestionLink = () =>
  document.querySelector('a[href^="/brain/skills"]')?.getAttribute("href");

/**
 * Drains fake timers (such as Damsko's live-region announcement hold) before
 * restoring real timers so `vi.useRealTimers()` never drops `sayNext` mid-queue
 * and leaves announcements stuck for later tests.
 */
const restoreTimers = (): void => {
  act(() => {
    root?.unmount();
  });
  root = undefined;
  for (let i = 0; i < 50 && vi.getTimerCount() > 0; i += 1) {
    vi.advanceTimersToNextTimer();
  }
  vi.useRealTimers();
};

const namingTimers: Parameters<typeof vi.useFakeTimers>[0] = {
  shouldAdvanceTime: true,
  toFake: [
    "setTimeout",
    "clearTimeout",
    "requestAnimationFrame",
    "cancelAnimationFrame",
  ],
};

/** The cards that ask to change the routine "Morning inbox". */
const changeCards = () => [
  ...document.querySelectorAll('[aria-label="Change “Morning inbox”"]'),
];

/** Closes what a test opened, and forgets what the tab kept of it. */
const leaves = async () => {
  act(() => {
    root?.unmount();
    toast.dismiss();
  });
  // Its chat's watch stops a moment after.
  await settled();
  root = undefined;
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  document.body.replaceChildren();
  localStorage.clear();
  forgetDrafts();
  forgetQuestions();
  sessionStorage.clear();
  // What the tab kept of chats is the person's: none for the next test.
  forgetActiveChats();
  setActiveChat(undefined, "chat");
  seen.chat = undefined;
  seen.ask = undefined;
  closeChat();
  dock.drawn = [];
  dock.opensAtOnce = false;
};

const photoFile = () =>
  new File([jpegOf(4032, 3024)], "roof.jpg", { type: "image/jpeg" });

const attachAndSend = async (
  file: File = photoFile(),
  words = "What is this?"
) => {
  await act(async () => {
    seen.chat?.composer.onAttach?.([file]);
    await Promise.resolve();
  });
  await typed(words);
  await sent();
};

const editWithModel = async (model: string) => {
  await press(buttonNamed("Edit"));
  act(() => {
    seen.chat?.composer.onModel(model);
  });
  await sent();
};

const failFirstSend = (failure: Error): (() => Promise<void>) => {
  let sends = 0;
  return async () => {
    sends += 1;
    await Promise.resolve();
    if (sends === 1) {
      throw failure;
    }
  };
};

describe("a chat's own page", () => {
  afterEach(leaves);

  it("restores an unread suggestion on return, rechecks removed chats and remembers Hide", async () => {
    let key: string | null = "a".repeat(64);
    const { removed, listChanged } = await opened(
      "first",
      undefined,
      endedAs({}, false),
      undefined,
      [],
      async () => await Promise.resolve(key)
    );
    const visible = vi.spyOn(document, "visibilityState", "get");
    const switchTab = async (state: DocumentVisibilityState) => {
      visible.mockReturnValue(state);
      act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await settled();
    };
    await switchTab("hidden");
    await switchTab("visible");
    expect(suggestionLink()).toBe(`/brain/skills?proposal=${key}`);
    listChanged({ ...summaryOf("first"), running: true });
    await settled();
    listChanged(summaryOf("first"));
    await settled();
    expect(suggestionLink()).toBe(`/brain/skills?proposal=${key}`);
    key = null;
    removed("another");
    await settled();
    expect(suggestionLink()).toBeUndefined();
    key = "b".repeat(64);
    removed("other");
    await settled();
    await press(buttonLabelled("Hide this suggestion"));
    expect(document.activeElement).toBe(box());
    await switchTab("hidden");
    await switchTab("visible");
    expect(suggestionLink()).toBeUndefined();
  });

  it("keeps the composer available without a repeating prompt when storage is blocked", async () => {
    const storage = localStorage;
    let blocked = false;
    const suggest = vi.fn<() => Promise<string>>(
      async () => await Promise.resolve("a".repeat(64))
    );
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => {
        if (key.startsWith("grasp.brain.")) {
          blocked = true;
          throw new Error("Blocked");
        }
        return storage.getItem(key);
      },
      setItem: storage.setItem.bind(storage),
      removeItem: storage.removeItem.bind(storage),
    });
    await opened(
      "first",
      undefined,
      endedAs({}, false),
      undefined,
      [],
      suggest
    );
    expect(suggest).not.toHaveBeenCalled();
    expect({
      blocked,
      prompt: suggestionLink(),
      composer: !!box(),
    }).toStrictEqual({ blocked: true, prompt: undefined, composer: true });
  });

  it("links a private procedure once per draft, without sending a question", async () => {
    let key = "a".repeat(64);
    const { router, asked } = await opened(
      "first",
      undefined,
      endedAs({}, false),
      undefined,
      [],
      async (id) => await Promise.resolve(id === "unrelated" ? null : key)
    );
    const go = async (chatId: string) => {
      await act(async () => {
        await router.navigate({ to: "/chats/$chatId", params: { chatId } });
      });
      await settled();
    };
    expect(suggestionLink()).toBe(`/brain/skills?proposal=${key}`);
    await go("second");
    expect(suggestionLink()).toBeUndefined();
    key = "b".repeat(64);
    await go("unrelated");
    expect(suggestionLink()).toBeUndefined();
    await go("first");
    expect({ link: suggestionLink(), asked }).toStrictEqual({
      link: `/brain/skills?proposal=${key}`,
      asked: [],
    });
  });

  it("opens Rename from the chat menu and waits for core before the new title takes the field's place", async () => {
    const { rename } = await opened("leave");
    const saved = Promise.withResolvers<boolean>();
    rename.mockImplementationOnce(async () => {
      await saved.promise;
    });
    const openedWith = await renameFromMenu("Annual leave");
    const waiting = renameField()?.readOnly;
    await act(async () => {
      saved.resolve(true);
      await saved.promise;
    });
    await settled();

    expect(openedWith).toStrictEqual({ title: "Chat leave", limit: 200 });
    expect(waiting).toBeTruthy();
    expect(rename).toHaveBeenCalledExactlyOnceWith("leave", "Annual leave");
    expect(renameField()).toBeNull();
    expect(document.querySelector("header")?.textContent).toContain(
      "Annual leave"
    );
  });

  it("offers no Rename in a chat begun with Stephen, whose bar has no title to rename in", async () => {
    const { router } = await opened("leave");
    await act(async () => {
      await router.navigate({
        to: "/chats/$chatId",
        params: { chatId: "leave" },
        state: { withStephen: "leave" },
      });
    });
    await settled();
    await press(buttonLabelled("More for this chat"));
    const menu = [...document.querySelectorAll('[role="menuitem"]')].map(
      wordsOf
    );
    expect(document.querySelector("header")?.textContent).toContain("Stephen");
    expect(menu).toContain("Delete");
    expect(menu).not.toContain("Rename");
  });

  it("keeps the typed title in the field and says so when the rename fails, and Escape brings the original back", async () => {
    const { rename } = await opened("leave");
    rename.mockRejectedValueOnce(new Error("Core refused"));
    await renameFromMenu("Annual leave");

    expect(renameField()?.value).toBe("Annual leave");
    expect(renameField()?.readOnly).toBeFalsy();
    expect(document.body.textContent).toContain(
      "The chat couldn't be renamed. Try again."
    );
    await act(async () => {
      renameField()?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
      );
      await Promise.resolve();
    });
    expect(document.querySelector("header")?.textContent).toContain(
      "Chat leave"
    );
  });

  it("says a chat Chat's start opened is being named while its name is still its first words, then draws in the name the person's list brings, and names it as it stands when opened again", async () => {
    // The name drawn in is handed to the page's head on a clock of the
    // test's own, moved on by hand.
    vi.useFakeTimers(namingTimers);
    try {
      // The name its start gave it, which core's reads and the person's
      // list say until core's own comes.
      const seed = summaryOf("chat-new").title;
      starting("chat-new", { key: crypto.randomUUID(), title: seed });
      openedStarting("chat-new", true);
      const { listChanged } = await opened("chat-new");
      const naming = headTitle();

      expect(document.querySelector("header")?.textContent).toContain(
        "Naming the chat"
      );

      // Core's name comes through the list alone: its read still says the seed.
      listChanged({ ...summaryOf("chat-new"), title: "Late invoices" });
      const drawing = headTitle();
      act(() => {
        vi.advanceTimersByTime(300);
      });
      const named = headTitle();
      act(() => {
        root?.unmount();
      });
      await opened("chat-new");

      expect({ naming, drawing, named, again: headTitle() }).toStrictEqual({
        naming: { renamable: false, words: seed },
        drawing: { renamable: false, words: "Late invoices" },
        named: { renamable: true, words: "Late invoices" },
        again: { renamable: true, words: seed },
      });
    } finally {
      restoreTimers();
    }
  });

  it("keeps the first words when naming takes too long and accepts a later title", async () => {
    vi.useFakeTimers(namingTimers);
    try {
      const seed = summaryOf("chat-new").title;
      starting("chat-new", { key: crypto.randomUUID(), title: seed });
      openedStarting("chat-new", true);
      const { listChanged } = await opened("chat-new");
      act(() => {
        vi.advanceTimersByTime(12_000);
      });
      act(() => {
        vi.advanceTimersByTime(300);
      });
      const waiting = headTitle();
      listChanged({ ...summaryOf("chat-new"), title: "Late invoices" });

      expect({ waiting, named: headTitle() }).toStrictEqual({
        waiting: { renamable: true, words: seed },
        named: { renamable: true, words: "Late invoices" },
      });
    } finally {
      restoreTimers();
    }
  });

  it("names a chat Chat's start opened as it stands when opened again after it was left while still being named", async () => {
    const seed = summaryOf("chat-new").title;
    starting("chat-new", { key: crypto.randomUUID(), title: seed });
    openedStarting("chat-new", true);
    await opened("chat-new");
    const naming = headTitle();
    act(() => {
      root?.unmount();
    });
    await opened("chat-new");

    expect({ naming, again: headTitle() }).toStrictEqual({
      naming: { renamable: false, words: seed },
      again: { renamable: true, words: seed },
    });
  });

  it("opens Rename from the menu at once while the chat is still being named, keeps what is typed when core's name comes, and leaves the name as it stands on Escape", async () => {
    vi.useFakeTimers(namingTimers);
    try {
      const seed = summaryOf("chat-new").title;
      starting("chat-new", { key: crypto.randomUUID(), title: seed });
      openedStarting("chat-new", true);
      const { listChanged, rename } = await opened("chat-new");
      const naming = headTitle();

      await press(buttonLabelled("More for this chat"));
      await press(
        [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].find(
          (item) => wordsOf(item) === "Rename"
        )
      );
      const field = renameField();
      const focused = field !== null && document.activeElement === field;
      await act(async () => {
        if (field !== null) {
          Reflect.getOwnPropertyDescriptor(
            HTMLInputElement.prototype,
            "value"
          )?.set?.call(field, "Annual review");
          field.dispatchEvent(new Event("input", { bubbles: true }));
        }
        await Promise.resolve();
      });
      listChanged({ ...summaryOf("chat-new"), title: "Late invoices" });
      const kept = renameField()?.value;
      await act(async () => {
        renameField()?.dispatchEvent(
          new KeyboardEvent("keydown", { key: "Escape", bubbles: true })
        );
        await Promise.resolve();
      });
      await settled();
      act(() => {
        vi.advanceTimersByTime(12_300);
      });
      await settled();

      expect({
        naming,
        focused,
        kept,
        open: renameField() !== null,
        head: headTitle(),
        renamed: rename.mock.calls,
      }).toStrictEqual({
        naming: { renamable: false, words: seed },
        focused: true,
        kept: "Annual review",
        open: false,
        head: { renamable: true, words: "Late invoices" },
        renamed: [],
      });
    } finally {
      restoreTimers();
    }
  });

  it("keeps its own chat open and asks only in it when something late selects another", async () => {
    const { asked } = await opened("chat-b");
    const before = activeChat("chat");

    // A read or a send for chat A, answered once B's page is open.
    act(() => {
      setActiveChat("chat-a", "chat");
    });
    await settled();
    await typed("Only for B");
    await sent();

    expect({ before, after: activeChat("chat"), asked }).toStrictEqual({
      before: "chat-b",
      after: "chat-b",
      asked: ["send chat-b Only for B"],
    });
  });

  it("changes nothing the page reads of the chat with a key, the first one too, only the box's own words", async () => {
    await opened("chat-1");
    const { chat } = seen;
    await typed("Who owes");
    await typed(" us?");

    expect({ same: seen.chat === chat, words: seen.box?.text }).toStrictEqual({
      same: true,
      words: "Who owes us?",
    });
  });

  it("clears only the words it sent, not those another tab put in the draft as it went", async () => {
    const { asked } = await opened("chat-1");
    await typed("Who owes us?");
    await act(async () => {
      // As storage has it before the tab is told of the other's change.
      localStorage.setItem(
        draftKeyOf(identity.userId, "chat-1", "chat"),
        JSON.stringify({ text: "Since when?", mentions: [] })
      );
      box()?.closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    await settled();

    expect({ asked, left: seen.box?.text }).toStrictEqual({
      asked: ["send chat-1 Who owes us?"],
      left: "Since when?",
    });
  });

  it("starts the next chat's page with an empty box, nothing typed for the last one", async () => {
    const { router } = await opened("chat-a");
    await typed("Half a thought for A");
    const typedForA = box()?.textContent;

    await act(async () => {
      await router.navigate({
        to: "/chats/$chatId",
        params: { chatId: "chat-b" },
      });
    });
    await settled();

    expect({ typedForA, onB: box()?.textContent }).toStrictEqual({
      typedForA: "Half a thought for A",
      onB: "",
    });
  });

  it.each([
    // Each in its own chat: what wasn't sent stays in its chat for the tab.
    // A question core can't take: sending it again never helps.
    {
      refused: agentErrors.create("agent.invalid_question"),
      why: agentErrors.create("agent.invalid_question").message,
      ways: ["Edit"],
    },
    // A change waits for its person, no run going on: its card first.
    {
      refused: agentErrors.create("agent.change_waiting"),
      why: agentErrors.create("agent.change_waiting").message,
      ways: ["Try again", "Edit"],
    },
    // What may pass says only why: Try again is the button beside it.
    {
      refused: new CoreTimeoutError(5000),
      why: "Grasp can't be reached right now.",
      ways: ["Try again", "Edit"],
    },
    {
      refused: new CoreTimeoutError(5000, { asked: true }),
      why: "Grasp is taking longer than usual.",
      ways: ["Try again", "Edit"],
    },
    {
      refused: agentErrors.create("agent.conversation_answering"),
      why: "Stephen is still answering one of your conversations.",
      ways: ["Try again", "Edit"],
    },
    {
      refused: agentErrors.create("agent.erasure_unchecked"),
      why: "Grasp couldn't check this chat just now.",
      ways: ["Try again", "Edit"],
    },
    {
      refused: agentErrors.create("agent.file_busy"),
      why: "The file's text couldn't be read just now.",
      ways: ["Try again", "Edit"],
    },
    {
      refused: internalErrors.create("internal.unexpected"),
      why: "Something went wrong.",
      ways: ["Try again", "Edit"],
    },
    {
      refused: modelErrors.create("model.failed"),
      why: "Grasp couldn't get an answer from the AI model.",
      ways: ["Try again", "Edit"],
    },
    {
      refused: modelErrors.create("model.provider_unavailable"),
      why: "The AI model isn't responding.",
      ways: ["Try again", "Edit"],
    },
    {
      refused: modelErrors.create("model.rate_limited"),
      why: "The AI model is busy.",
      ways: ["Try again", "Edit"],
    },
    {
      refused: modelErrors.create("model.timeout"),
      why: "The AI model took too long to answer.",
      ways: ["Try again", "Edit"],
    },
    {
      refused: requestErrors.create("request.rate_limited"),
      why: "Grasp is getting too many requests.",
      ways: ["Try again", "Edit"],
    },
    {
      refused: requestErrors.create("request.timeout"),
      why: "This took too long to reach Grasp.",
      ways: ["Try again", "Edit"],
    },
    // Read once they are signed in again.
    {
      refused: authErrors.create("auth.unauthenticated"),
      why: "You were signed out.",
      ways: ["Try again", "Edit"],
    },
  ])(
    "shows a question in the thread the moment it is sent, and keeps it there as not sent, with why, once it is refused ($why), the box left as it is",
    async ({ refused, why, ways }) => {
      const taken = Promise.withResolvers<undefined>();
      await opened(
        `unsent ${why}`,
        undefined,
        async (_chatId, _after, onUpdate) => {
          await Promise.resolve();
          onUpdate({
            messages: [
              {
                id: 1,
                role: "user",
                text: "Which deals closed?",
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
          return await Promise.withResolvers<never>().promise;
        },
        async () => {
          await taken.promise;
        }
      );
      await typed("And which are late?");
      await sent();
      // The thread, drawn once a chat is shown.
      await vi.waitFor(async () => {
        await settled();
        expect(document.querySelector("article")).not.toBeNull();
      });
      const meanwhile = {
        box: box()?.textContent,
        thread: [...document.querySelectorAll("article")].map((row) =>
          wordsOf(row)
        ),
      };
      await typed("Only this month");
      await act(async () => {
        taken.reject(refused);
        await taken.promise.catch(() => {});
      });
      await settled();

      // Said once, as it fails: the line itself is no live region.
      await vi.waitFor(() => {
        expect(spoken()).toContain(`Not sent. ${why}`);
      });

      expect({
        meanwhile,
        box: box()?.textContent,
        thread: [...document.querySelectorAll("article")].filter((row) =>
          row.textContent.includes("And which are late?")
        ).length,
        said: rowOf("Not sent.")?.textContent.includes(`Not sent. ${why}`),
        ways: waysOn(),
      }).toStrictEqual({
        meanwhile: {
          box: "",
          thread: [
            expect.stringContaining("Which deals closed?"),
            expect.stringContaining("And which are late?"),
          ],
        },
        box: "Only this month",
        thread: 1,
        said: true,
        ways,
      });
    }
  );

  it("takes a question with an inline file that wasn't sent back into the box on Edit, ahead of words typed since, without looping when its offset lands mid-word", async () => {
    const taken = Promise.withResolvers<undefined>();
    await opened(
      "unsent-inline",
      undefined,
      async (_chatId, _after, onUpdate) => {
        await Promise.resolve();
        onUpdate({
          messages: [
            {
              id: 1,
              role: "user",
              text: "Which deals closed?",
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
        return await Promise.withResolvers<never>().promise;
      },
      async () => {
        await taken.promise;
      }
    );
    await typed("Compare");
    await act(async () => {
      seen.chat?.composer.onInlineFiles([
        { id: "inline-mid", file: new File(["a"], "chart.png"), offset: 7 },
      ]);
      await Promise.resolve();
    });
    await sent();
    await typed("Only this month");
    await act(async () => {
      taken.reject(agentErrors.create("agent.invalid_question"));
      await taken.promise.catch(() => {});
    });
    await settled();
    await press(buttonNamed("Edit"));

    expect({
      hasCompare: box()?.textContent.includes("Compare"),
      hasLater: box()?.textContent.includes("Only this month"),
      inline: seen.box?.inlineFiles.map(({ file }) => file.name),
    }).toStrictEqual({
      hasCompare: true,
      hasLater: true,
      inline: ["chart.png"],
    });
  });

  it("puts a picture that failed to send back over words and a file added since, on Edit, each reference still its own file's", async () => {
    const taken = Promise.withResolvers<undefined>();
    const { asked, named } = await opened(
      "chat-picture",
      undefined,
      undefined,
      async () => {
        await taken.promise.catch((error: unknown) => {
          if (asked.length === 1) {
            throw error;
          }
        });
      }
    );
    await act(async () => {
      seen.chat?.composer.onAttach?.([
        new File(["image"], "roof.png", { type: "image/png" }),
      ]);
      await Promise.resolve();
    });
    await sent();
    await typed("Check ");
    await pasted(new File(["a,b"], "costs.csv", { type: "text/csv" }));
    await act(async () => {
      taken.reject(agentErrors.create("agent.invalid_question"));
      await taken.promise.catch(() => {});
    });
    await settled();
    await press(buttonNamed("Edit"));
    const back = {
      words: seen.box?.text.trimEnd(),
      over: seen.box?.files.map(({ name }) => name),
      inWords: seen.box?.inlineFiles.map(({ file }) => file.name),
    };
    await sent();

    expect({ back, asked, named }).toStrictEqual({
      back: { words: "Check", over: ["roof.png"], inWords: ["costs.csv"] },
      asked: [
        "send chat-picture [Attachment 1]",
        expect.stringMatching(/^send chat-picture Check \[Attachment 1\]\s*$/u),
      ],
      // The picture core has already, after the file the words name first.
      named: [["file-1"], ["file-2", "file-1"]],
    });
  });

  it("offers a page question above an inline-only draft until the person adds it", async () => {
    await opened("chat-files");
    await pasted(new File(["a,b"], "shot.csv", { type: "text/csv" }));
    act(() => {
      seen.ask?.("Summarise this", "Summary");
    });
    const offer = seen.chat === undefined ? undefined : askOfferOf(seen.chat);
    const before = seen.box?.text.trim();
    act(() => {
      offer?.onAdd();
    });
    expect({
      before,
      offered: offer?.text,
      after: seen.box?.text,
      files: seen.box?.inlineFiles.map(({ file }) => file.name),
    }).toStrictEqual({
      before: "",
      offered: "Summarise this",
      after: "Summarise this",
      files: ["shot.csv"],
    });
  });

  it("keeps tray and inline changes in one tick and admits only the remaining files", async () => {
    await opened("chat-files");
    const composer = seen.chat?.composer;
    // All but the last three places, taken before.
    const before = Array.from(
      { length: chatFilesPerQuestionMax - 3 },
      (_, at) => `file-${at}.csv`
    );
    act(() => {
      composer?.onAttach(before.map((name) => csvFile(name)));
      composer?.onInlineFiles([
        { id: "inline", file: csvFile("three.csv"), offset: 0 },
      ]);
      composer?.onAttach([
        csvFile("four.csv"),
        csvFile("five.csv"),
        csvFile("six.csv"),
      ]);
    });
    expect({
      tray: seen.box?.files.map(({ name }) => name),
      inline: seen.box?.inlineFiles.map(({ file }) => file.name),
      problem: seen.chat?.composer.failure,
    }).toStrictEqual({
      tray: [...before, "four.csv", "five.csv"],
      inline: ["three.csv"],
      problem:
        "A message can carry up to 50 files, and a chat up to 200. Start a new chat to attach more.",
    });
  });

  it("attaches a file again with the key it went with on the next connection when the one it went on broke mid-upload, and the question names it once", async () => {
    const { asked, attachedWith, named } = await opened(
      "chat-files",
      undefined,
      undefined,
      undefined,
      // Core took it; the socket broke before its answer came back.
      [droppedUnder()]
    );
    await act(async () => {
      seen.chat?.composer.onAttach?.([new File(["a,b"], "rows.csv")]);
      await Promise.resolve();
    });
    await typed("What do these rows say?");

    await sent();

    const [key] = attachedWith;
    expect({
      keys: attachedWith,
      asked,
      named,
    }).toStrictEqual({
      // The same both times, so core, which keeps the file under its key,
      // attaches it once.
      keys: [expect.stringMatching(/^[\da-f-]{36}$/u), key],
      asked: ["send chat-files What do these rows say?"],
      named: [["file-2"]],
    });
  });

  it("sends a photo at the size the question's model reads it at", async () => {
    stubDrawing(4032, 3024, 400);
    const { attachedBytes } = await opened(
      "chat-photo",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { models: ["anthropic/claude-sonnet-5-5"] }
    );
    await attachAndSend();

    expect(attachedBytes).toStrictEqual([400]);
  });

  it("uploads the original photo under a new key and retires the unused scaled copy before attaching when editing a failed send at the chat's file cap", async () => {
    stubDrawing(4032, 3024, 400);
    // One slot left in the chat: a replacement only fits once the unused
    // superseded ready copy is retired before attaching it.
    const live = new Set<string>();
    const { attachedBytes, attachedWith, removedFiles, named } = await opened(
      "chat-photo-switch",
      undefined,
      undefined,
      failFirstSend(modelErrors.create("model.provider_unavailable")),
      undefined,
      undefined,
      {
        models: ["anthropic/claude-sonnet-5-5", "openai/gpt-5"],
        onAttach: (id) => {
          if (live.size >= 1) {
            throw agentErrors.create("agent.too_many_files");
          }
          live.add(id);
        },
        removeFile: async (_chatId, id) => {
          live.delete(id);
          await Promise.resolve();
        },
      }
    );
    await attachAndSend();
    await editWithModel("openai/gpt-5");

    expect({
      bytes: attachedBytes,
      sameKey: attachedWith[0] === attachedWith[1],
      removed: removedFiles,
      live: [...live],
      named,
    }).toStrictEqual({
      bytes: [400, 1000],
      sameKey: false,
      removed: ["file-1"],
      live: ["file-2"],
      named: [["file-1"], ["file-2"]],
    });
  });

  it("holds the replacement upload when retirement fails transiently, even with room, and retries on reconnect or Try again", async () => {
    stubDrawing(4032, 3024, 400);
    // Room in the chat, so if retirement's error were swallowed the replacement
    // would upload immediately and strand file-1 once send succeeded.
    const live = new Set<string>();
    let removes = 0;
    const { attachedBytes, removedFiles, named } = await opened(
      "chat-photo-transient-retire",
      undefined,
      undefined,
      failFirstSend(modelErrors.create("model.provider_unavailable")),
      undefined,
      undefined,
      {
        models: ["anthropic/claude-sonnet-5-5", "openai/gpt-5"],
        onAttach: (id) => {
          live.add(id);
        },
        removeFile: async (_chatId, id) => {
          removes += 1;
          if (removes === 1) {
            throw agentErrors.create("agent.busy");
          }
          live.delete(id);
          await Promise.resolve();
        },
      }
    );
    await attachAndSend();
    await editWithModel("openai/gpt-5");
    const afterFailedRemove = {
      bytes: [...attachedBytes],
      removed: [...removedFiles],
      live: [...live],
      named: [...named],
    };
    await press(buttonNamed("Try again"));

    expect({
      afterFailedRemove,
      bytes: attachedBytes,
      removed: removedFiles,
      live: [...live],
      named,
    }).toStrictEqual({
      afterFailedRemove: {
        bytes: [400],
        removed: ["file-1"],
        live: ["file-1"],
        named: [["file-1"]],
      },
      bytes: [400, 1000],
      removed: ["file-1", "file-1"],
      live: ["file-2"],
      named: [["file-1"], ["file-2"]],
    });
  });

  it("never reuses a superseded ready file when removal succeeded on core but its answer was lost and the person switches back", async () => {
    stubDrawing(4032, 3024, 400);
    const live = new Set<string>();
    let removes = 0;
    const { attachedBytes, removedFiles, named } = await opened(
      "chat-photo-lost-remove",
      undefined,
      undefined,
      failFirstSend(modelErrors.create("model.provider_unavailable")),
      undefined,
      undefined,
      {
        models: ["anthropic/claude-sonnet-5-5", "openai/gpt-5"],
        onAttach: (id) => {
          live.add(id);
        },
        removeFile: async (_chatId, id) => {
          removes += 1;
          if (!live.has(id)) {
            throw agentErrors.create("agent.file_not_found");
          }
          live.delete(id);
          if (removes === 1) {
            throw new CoreTimeoutError(5000, { asked: true });
          }
          await Promise.resolve();
        },
      }
    );
    await attachAndSend();
    await editWithModel("openai/gpt-5");
    const afterLostRemove = [...attachedBytes];
    await editWithModel("anthropic/claude-sonnet-5-5");

    expect({
      afterLostRemove,
      bytes: attachedBytes,
      removed: removedFiles,
      live: [...live],
      named,
    }).toStrictEqual({
      afterLostRemove: [400],
      bytes: [400, 400],
      removed: ["file-1", "file-1"],
      live: ["file-2"],
      named: [["file-1"], ["file-2"]],
    });
  });

  it("retries a dropped retirement on the next connection without racing the replacement upload", async () => {
    stubDrawing(4032, 3024, 400);
    const live = new Set<string>();
    let removes = 0;
    const { attachedBytes, removedFiles, named } = await opened(
      "chat-photo-dropped-retire",
      undefined,
      undefined,
      failFirstSend(modelErrors.create("model.provider_unavailable")),
      undefined,
      undefined,
      {
        models: ["anthropic/claude-sonnet-5-5", "openai/gpt-5"],
        onAttach: (id) => {
          if (live.size >= 1) {
            throw agentErrors.create("agent.too_many_files");
          }
          live.add(id);
        },
        removeFile: async (_chatId, id) => {
          removes += 1;
          if (removes === 1) {
            throw droppedUnder();
          }
          live.delete(id);
          await Promise.resolve();
        },
      }
    );
    await attachAndSend();
    await editWithModel("openai/gpt-5");

    expect({
      bytes: attachedBytes,
      removed: removedFiles,
      live: [...live],
      named,
    }).toStrictEqual({
      bytes: [400, 1000],
      removed: ["file-1", "file-1"],
      live: ["file-2"],
      named: [["file-1"], ["file-2"]],
    });
  });

  it("does not reuse a retired ready file ID when its replacement fails and the person switches back", async () => {
    stubDrawing(4032, 3024, 400);
    const { attachedBytes, removedFiles, named } = await opened(
      "chat-photo-failed-replace",
      undefined,
      undefined,
      failFirstSend(modelErrors.create("model.provider_unavailable")),
      [undefined, internalErrors.create("internal.unexpected")],
      undefined,
      { models: ["anthropic/claude-sonnet-5-5", "openai/gpt-5"] }
    );
    await attachAndSend();
    await editWithModel("openai/gpt-5");
    await editWithModel("anthropic/claude-sonnet-5-5");

    expect({
      bytes: attachedBytes,
      removed: removedFiles,
      named,
    }).toStrictEqual({
      bytes: [400, 1000, 400],
      removed: ["file-1"],
      named: [["file-1"], ["file-3"]],
    });
  });

  it("uses a new attach key when editing a mid-upload failure for a model with different photo bytes", async () => {
    stubDrawing(4032, 3024, 400);
    const { attachedBytes, attachedWith, removedFiles, named } = await opened(
      "chat-photo-mid-upload",
      undefined,
      undefined,
      undefined,
      [internalErrors.create("internal.unexpected")],
      undefined,
      { models: ["anthropic/claude-sonnet-5-5", "openai/gpt-5"] }
    );
    await attachAndSend();
    await editWithModel("openai/gpt-5");

    expect({
      bytes: attachedBytes,
      sameKey: attachedWith[0] === attachedWith[1],
      removed: removedFiles,
      named,
    }).toStrictEqual({
      bytes: [400, 1000],
      sameKey: false,
      removed: [],
      named: [["file-2"]],
    });
  });

  it("changes the attach key on a retry whose bytes changed after a transient decode failure, and keeps it when bytes match", async () => {
    stubDrawing(4032, 3024, 400);
    let decodes = 0;
    vi.stubGlobal("createImageBitmap", async () => {
      decodes += 1;
      if (decodes === 1) {
        await Promise.reject(new DOMException("No", "InvalidStateError"));
      }
      return await Promise.resolve({
        width: 4032,
        height: 3024,
        close: () => {},
      });
    });
    const first = await opened(
      "chat-photo-decode-retry",
      undefined,
      undefined,
      undefined,
      [droppedUnder(), droppedUnder()],
      undefined,
      { models: ["anthropic/claude-sonnet-5-5"] }
    );
    await attachAndSend();
    // Auto-retry ran once (bytes changed 1000 -> 400 under a new key);
    // the second drop leaves Try again, which reuses that key for the same 400 bytes.
    await press(buttonNamed("Try again"));

    expect({
      bytes: first.attachedBytes,
      changedAfterDecode: first.attachedWith[0] !== first.attachedWith[1],
      reusedWhenSame: first.attachedWith[1] === first.attachedWith[2],
      named: first.named,
    }).toStrictEqual({
      bytes: [1000, 400, 400],
      changedAfterDecode: true,
      reusedWhenSame: true,
      named: [["file-3"]],
    });
  });

  it("reuses a ready scaled photo on an unchanged retry without uploading again or retiring it", async () => {
    stubDrawing(4032, 3024, 400);
    const { attachedBytes, removedFiles, named } = await opened(
      "chat-photo-retry-same",
      undefined,
      undefined,
      failFirstSend(agentErrors.create("agent.busy")),
      undefined,
      undefined,
      { models: ["anthropic/claude-sonnet-5-5"] }
    );
    await attachAndSend();
    // Even if decoding fails on the retry, the ready file is reused as is.
    vi.stubGlobal("createImageBitmap", async () => {
      await Promise.reject(new DOMException("No", "InvalidStateError"));
    });
    await press(buttonNamed("Try again"));

    expect({
      bytes: attachedBytes,
      removed: removedFiles,
      named,
    }).toStrictEqual({
      bytes: [400],
      removed: [],
      named: [["file-1"], ["file-1"]],
    });
  });

  it("never removes a file a sent question already carried when switching models after a lost send answer", async () => {
    stubDrawing(4032, 3024, 400);
    let update: ((next: ChatUpdate) => void) | undefined;
    const { attachedBytes, removedFiles, named, questions } = await opened(
      "chat-photo-claimed",
      undefined,
      async (_chatId, _after, onUpdate) => {
        await Promise.resolve();
        update = onUpdate;
        return await Promise.withResolvers<never>().promise;
      },
      failFirstSend(new CoreTimeoutError(5000, { asked: true })),
      undefined,
      undefined,
      { models: ["anthropic/claude-sonnet-5-5", "openai/gpt-5"] }
    );
    await attachAndSend();
    await press(buttonNamed("Edit"));
    // Core actually took the first send and now pushes it carrying file-1.
    act(() => {
      update?.({
        ...answering([]),
        messages: [
          {
            id: 1,
            role: "user",
            text: "What is this?",
            files: [
              {
                id: "file-1",
                name: "roof.jpg",
                type: "jpeg",
                bytes: 400,
                createdAt: "2026-11-01T08:00:00.000Z",
              },
            ],
            at: "2026-11-01T08:00:00.000Z",
            ...(questions[0]?.key === undefined
              ? {}
              : { key: questions[0].key }),
          },
        ],
      });
    });
    await settled();
    act(() => {
      seen.chat?.composer.onModel("openai/gpt-5");
    });
    await sent();

    expect({
      bytes: attachedBytes,
      removed: removedFiles,
      named,
    }).toStrictEqual({
      bytes: [400, 1000],
      removed: [],
      named: [["file-1"], ["file-2"]],
    });
  });

  it("still sends the replacement photo when core refuses retiring the superseded one", async () => {
    stubDrawing(4032, 3024, 400);
    const { attachedBytes, removedFiles, named } = await opened(
      "chat-photo-retire-refused",
      undefined,
      undefined,
      failFirstSend(modelErrors.create("model.provider_unavailable")),
      undefined,
      undefined,
      {
        models: ["anthropic/claude-sonnet-5-5", "openai/gpt-5"],
        removeFile: async () => {
          await Promise.reject(agentErrors.create("agent.file_not_found"));
        },
      }
    );
    await attachAndSend();
    await editWithModel("openai/gpt-5");

    expect({
      bytes: attachedBytes,
      removed: removedFiles,
      named,
    }).toStrictEqual({
      bytes: [400, 1000],
      removed: ["file-1"],
      named: [["file-1"], ["file-2"]],
    });
  });

  it("reuses a non-photo file across model switches without attaching twice or retiring it", async () => {
    const { attachedBytes, removedFiles, named } = await opened(
      "chat-csv-model-switch",
      undefined,
      undefined,
      failFirstSend(modelErrors.create("model.provider_unavailable")),
      undefined,
      undefined,
      { models: ["openai/gpt-5", "anthropic/claude-sonnet-5-5"] }
    );
    await attachAndSend(csvFile("rows.csv"), "What do these rows say?");
    await editWithModel("anthropic/claude-sonnet-5-5");

    expect({
      attaches: attachedBytes.length,
      removed: removedFiles,
      named,
    }).toStrictEqual({
      attaches: 1,
      removed: [],
      named: [["file-1"], ["file-1"]],
    });
  });

  it("sends a question that wasn't sent again from the thread, once, its file attached once, and drops the line that said so", async () => {
    const { asked, attachedWith, named } = await opened(
      "unsent-again",
      undefined,
      undefined,
      async () => {
        await Promise.resolve();
        if (asked.length === 1) {
          throw agentErrors.create("agent.busy");
        }
      }
    );
    await act(async () => {
      seen.chat?.composer.onAttach?.([csvFile("rows.csv")]);
      await Promise.resolve();
    });
    await typed("What do these rows say?");
    await sent();
    await vi.waitFor(async () => {
      await settled();
      expect(waysOn()).toStrictEqual(["Try again", "Edit"]);
    });
    await press(buttonNamed("Try again"));

    expect({
      ways: waysOn(),
      box: box()?.textContent,
      asked,
      attached: attachedWith.length,
      named,
    }).toStrictEqual({
      ways: [],
      box: "",
      asked: Array.from({ length: 2 }).fill(
        "send unsent-again What do these rows say?"
      ),
      attached: 1,
      named: [["file-1"], ["file-1"]],
    });
  });

  it("sends a question that wasn't sent again as it was asked, whatever the box says since, after a reload too, and drops it once core has it", async () => {
    let update: ((next: ChatUpdate) => void) | undefined;
    let refuses = true;
    const { questions } = await opened(
      "unsent-same",
      undefined,
      async (_chatId, _after, onUpdate) => {
        await Promise.resolve();
        update = onUpdate;
        return await Promise.withResolvers<never>().promise;
      },
      async () => {
        await Promise.resolve();
        if (refuses) {
          throw new CoreTimeoutError(5000, { asked: true });
        }
      }
    );
    await typed("Are we on track?");
    await sent();
    act(() => {
      seen.chat?.composer.onModel("openai/gpt-5-mini");
    });
    await typed("Another thing");
    await press(buttonNamed("Try again"));
    reloaded();
    refuses = false;
    await press(buttonNamed("Try again"));
    const [first, ...again] = questions;
    // Core had it all along: its copy takes the row's place.
    act(() => {
      update?.({
        ...answering([]),
        messages: [
          {
            id: 1,
            role: "user",
            text: "Are we on track?",
            at: "2026-11-01T08:00:00.000Z",
            ...(first?.key === undefined ? {} : { key: first.key }),
          },
        ],
      });
    });
    await settled();
    reloaded();
    await settled();

    expect({
      model: seen.chat?.composer.model,
      again,
      rows: drawn("Are we on track?").length,
      ways: waysOn(),
      box: box()?.textContent,
    }).toStrictEqual({
      model: "openai/gpt-5-mini",
      again: [first, first],
      rows: 1,
      ways: [],
      box: "Another thing",
    });
  });

  it("sends a question again only while core knows it by its key, and after that offers Edit alone, in a tab left open as after a reload", async () => {
    vi.setSystemTime("2026-12-01T09:00:00.000Z");
    const { asked } = await opened(
      "unsent-day",
      undefined,
      undefined,
      async () => {
        await Promise.resolve();
        throw new CoreTimeoutError(5000, { asked: true });
      }
    );
    await typed("Did this arrive?");
    await sent();
    vi.setSystemTime("2026-12-02T07:59:00.000Z");
    await press(buttonNamed("Try again"));
    const inTime = { sends: asked.length, ways: waysOn() };
    const stored = keptNow();
    vi.setSystemTime("2026-12-02T08:00:00.000Z");
    await press(buttonNamed("Try again"));
    const late = { sends: asked.length, ways: waysOn() };
    // The page closed before the press: storage has it as it failed.
    for (const [key, value] of stored) {
      localStorage.setItem(key, value);
    }
    reloaded();

    expect({ inTime, late, again: waysOn() }).toStrictEqual({
      inTime: { sends: 2, ways: ["Try again", "Edit"] },
      late: { sends: 2, ways: ["Edit"] },
      again: ["Edit"],
    });
  });

  it("counts how long core knows a question from its first try, taken back and sent as it was too", async () => {
    vi.setSystemTime("2026-12-01T09:00:00.000Z");
    const { questions } = await opened(
      "unsent-first",
      undefined,
      undefined,
      async () => {
        await Promise.resolve();
        throw new CoreTimeoutError(5000, { asked: true });
      }
    );
    await typed("Did this arrive?");
    await sent();
    vi.setSystemTime("2026-12-02T07:59:00.000Z");
    await press(buttonNamed("Edit"));
    await sent();
    const inTime = waysOn();
    vi.setSystemTime("2026-12-02T08:00:00.000Z");
    await press(buttonNamed("Try again"));
    const late = waysOn();
    await press(buttonNamed("Edit"));
    await sent();
    const [first, same, other] = questions.map(({ key }) => key);

    expect({
      inTime,
      late,
      sends: questions.length,
      sameKey: same === first,
      otherKey: other !== first,
      // A question of its own by then, counted from its own first try.
      after: waysOn(),
    }).toStrictEqual({
      inTime: ["Try again", "Edit"],
      late: ["Edit"],
      sends: 3,
      sameKey: true,
      otherKey: true,
      after: ["Try again", "Edit"],
    });
  });

  it("forgets a question that seemed not sent once core turns out to have it, never bringing it back after a reload", async () => {
    let update: ((next: ChatUpdate) => void) | undefined;
    const { questions } = await opened(
      "unsent-had",
      undefined,
      async (_chatId, _after, onUpdate) => {
        await Promise.resolve();
        update = onUpdate;
        return await Promise.withResolvers<never>().promise;
      },
      async () => {
        await Promise.resolve();
        throw new CoreTimeoutError(5000, { asked: true });
      }
    );
    await typed("Did this arrive?");
    await sent();
    const failed = waysOn();
    const key = questions[0]?.key;
    act(() => {
      update?.(
        answering([
          {
            id: "8",
            text: "Did this arrive?",
            ...(key === undefined ? {} : { key }),
          },
        ])
      );
    });
    await settled();
    reloaded();

    expect({
      failed,
      kept: questionsIn("unsent-had"),
      rows: drawn("Did this arrive?").length,
      ways: waysOn(),
      box: box()?.textContent,
    }).toStrictEqual({
      failed: ["Try again", "Edit"],
      kept: [],
      rows: 1,
      ways: [],
      box: "",
    });
  });

  it("takes a question that wasn't sent back into the box once, however fast Edit is pressed, under the quote waiting there, the cursor with it", async () => {
    await opened("unsent-edit", undefined, undefined, async () => {
      await Promise.resolve();
      throw agentErrors.create("agent.busy");
    });
    await typed("Is this right?");
    await sent();
    act(() => {
      seen.chat?.composer.onText("> Paid late\n\n");
    });
    const edit = buttonNamed("Edit");
    act(() => {
      edit?.click();
      edit?.click();
    });
    await settled();

    expect({
      text: seen.box?.text,
      ways: waysOn(),
      focused: document.activeElement === box(),
    }).toStrictEqual({
      text: "> Paid late\n\nIs this right?",
      ways: [],
      focused: true,
    });
  });

  it("keeps what wasn't sent in sight once core has its chat no more, and takes all of it into a new chat on Edit", async () => {
    const dropped = Promise.withResolvers<never>();
    const { router } = await opened(
      "unsent-gone",
      undefined,
      async () => await dropped.promise,
      async () => {
        await Promise.resolve();
        throw new CoreTimeoutError(5000);
      }
    );
    await typed("Where were we?");
    await sent();
    await typed("And what is next?");
    await sent();
    await act(async () => {
      dropped.reject(agentErrors.create("agent.chat_not_found"));
      await dropped.promise.catch(() => {});
    });
    await settled();
    const kept = {
      rows: drawn("Where were we?").length + drawn("And what is next?").length,
      ways: waysOn(),
      open: activeChat("chat"),
    };
    await press(buttonNamed("Edit"));

    expect({
      kept,
      at: router.state.location.pathname,
      open: activeChat("chat"),
      draft: draftFor(identity.userId, undefined, "chat").text,
    }).toStrictEqual({
      kept: { rows: 2, ways: ["Edit", "Edit"], open: "unsent-gone" },
      at: "/",
      open: undefined,
      draft: "Where were we?\n\nAnd what is next?",
    });
  });

  it.each([
    { became: "refused", id: "start-refused", made: false },
    { became: "made since", id: "start-made", made: true },
  ])(
    "never takes a chat for one still to be made after a reload, once it was $became",
    async ({ id, made }) => {
      starting(id, { key: crypto.randomUUID(), title: "Where were we?" });
      let there = false;
      await opened(
        id,
        undefined,
        async (_chatId, _after, onUpdate) => {
          await Promise.resolve();
          if (!there) {
            throw agentErrors.create("agent.chat_not_found");
          }
          onUpdate({ ...answering([]), running: false, partial: null });
          return await Promise.withResolvers<never>().promise;
        },
        async () => {
          await Promise.resolve();
          there = made;
          throw agentErrors.create(
            made ? "agent.busy" : "agent.chat_not_found"
          );
        }
      );
      await typed("Where were we?");
      await sent();
      reloaded();
      await settled();

      expect({
        kept: questionsIn(id).map(({ text }) => text),
        starts: startOf(id),
      }).toStrictEqual({ kept: ["Where were we?"], starts: undefined });
    }
  );

  it.each([
    { did: "sent it", id: "tab-sent", made: true },
    { did: "took it back", id: "tab-took", made: false },
  ])(
    "looks for a new chat again once another tab $did, rather than wait for it for good",
    async ({ id, made }) => {
      starting(id, { key: crypto.randomUUID(), title: "Question 1" });
      let there = false;
      await opened(
        id,
        undefined,
        async (_chatId, _after, onUpdate) => {
          await Promise.resolve();
          if (!there) {
            throw agentErrors.create("agent.chat_not_found");
          }
          onUpdate({
            ...answering([]),
            messages: [
              {
                id: 1,
                role: "user",
                text: "Question 1",
                at: "2026-11-01T08:00:00.000Z",
              },
            ],
          });
          return await Promise.withResolvers<never>().promise;
        },
        async () => {
          await Promise.resolve();
          throw new CoreTimeoutError(5000);
        }
      );
      await typed("Question 1");
      await sent();
      there = made;
      const [key = ""] =
        keptNow().find(([each]) => each.includes(`.${id}.`)) ?? [];
      act(() => {
        localStorage.removeItem(key);
        window.dispatchEvent(
          new StorageEvent("storage", { key, newValue: null })
        );
      });
      await settled();

      expect({ ...shows(), asks: box() !== null }).toStrictEqual({
        skeleton: false,
        questions: made ? ["Question 1"] : [],
        // Core has no such chat: not found, with nothing to ask in.
        asks: made,
      });
    }
  );

  it("takes a new chat's first question back into its box with nothing left loading over it", async () => {
    starting("start-edit", { key: crypto.randomUUID(), title: "Question 1" });
    await opened(
      "start-edit",
      undefined,
      async () => {
        await Promise.resolve();
        throw agentErrors.create("agent.chat_not_found");
      },
      async () => {
        await Promise.resolve();
        throw modelErrors.create("model.not_allowed");
      }
    );
    await typed("Question 1");
    await sent();
    await press(buttonNamed("Edit"));

    expect({
      skeleton: shows().skeleton,
      ways: waysOn(),
      box: box()?.textContent,
    }).toStrictEqual({ skeleton: false, ways: [], box: "Question 1" });
  });

  it("shows the chat to ask in at once, its name as the person's list has it, while core's read of it is still on its way", async () => {
    await opened(
      "chat-a",
      async () => await Promise.withResolvers<never>().promise
    );

    expect({
      box: box() !== null,
      named: document.body.textContent.includes("Chat chat-a"),
    }).toStrictEqual({ box: true, named: true });
  });

  it("says why a sign-in from a card came back without connecting, once, until it is closed or they leave the chat, and not again on a reload", async () => {
    const { router } = await opened(
      "chat-a?connectionError=connection.provider_refused&connectionRelease=26.11.900",
      undefined,
      undefined,
      undefined,
      undefined,
      undefined,
      { strict: true }
    );
    await settled();
    const here = {
      said: unfinished(),
      closes: [...document.querySelectorAll("button")].filter(
        (each) => each.getAttribute("aria-label") === "Close"
      ).length,
      at: router.state.location.href,
      box: box() !== null,
    };
    await act(async () => {
      await router.navigate({
        to: "/chats/$chatId",
        params: { chatId: "chat-b" },
      });
    });
    await settled();

    expect({ here, inAnother: unfinished() }).toStrictEqual({
      here: { said: 1, closes: 1, at: "/chats/chat-a", box: true },
      inAnother: 0,
    });
  });

  it.each([
    { chat: "Grasp", binding: undefined },
    { chat: "a Soul", binding: withAda },
  ])(
    "leaves the answers before alone while the next one of $chat is written, word by word",
    async ({ chat, binding }) => {
      let read = 0;
      const steps = [
        {
          callId: "call-1",
          tool: "searchBrain",
          codeBefore: 0,
          get input() {
            read += 1;
            return { question: "order" };
          },
        },
      ];
      const first = [message(1, "user"), message(2, "assistant")].map((each) =>
        each.role === "assistant" ? { ...each, tools: steps } : each
      );
      const watching = Promise.withResolvers<(next: ChatUpdate) => void>();
      const update = {
        ...answering([]),
        partial: null,
        ...(binding === undefined ? {} : { binding }),
      };
      await opened(`long-${chat}`, undefined, async (_id, _after, onUpdate) => {
        watching.resolve(onUpdate);
        onUpdate({ ...update, messages: [...first, message(3, "user")] });
        return await Promise.withResolvers<never>().promise;
      });
      const push = await watching.promise;
      const write = async (from: number, text: string) => {
        await act(async () => {
          push({
            ...update,
            messages: [],
            partial: {
              from,
              text,
              code: [],
              tools: [],
              reasoning: { from: 0, text: "" },
            },
          });
          await Promise.resolve();
        });
      };
      const before = read;
      const row = rowOf("Answer 2");
      await write(0, "It leaves");
      await write(9, " on Monday");
      await write(19, " and arrives soon.");
      expect(before).toBeGreaterThan(0);
      expect(read).toBe(before);
      // Nor is it another element: the thread stands as it was first drawn.
      expect(rowOf("Answer 2")).toBe(row);
      await act(async () => {
        push({
          ...update,
          messages: [message(4, "assistant")],
          running: false,
        });
        await Promise.resolve();
      });
      await vi.waitFor(async () => {
        await settled();
        expect(threadLog().textContent).toContain("Answer 4");
      });
    }
  );

  it("opens at the question when an answer finished on Apps and the person returns to the same chat", async () => {
    const chat = await followedThread("away", "running");
    await chat.leave();
    await chat.answer();
    expect(chat.markRead.mock.calls).toStrictEqual([["away", 3]]);
    await chat.back();
    expect(threadLog().scrollTop).toBe(384);
    expect(chat.markRead).toHaveBeenLastCalledWith("away", 4);
  });

  it("restores where the person scrolled after reading an unread answer and going to Apps", async () => {
    measureThread();
    const chat = await followedThread("read", "answered");
    expect(chat.markRead).toHaveBeenCalledWith("read", 4);
    const log = threadLog();
    expect(log.scrollTop).toBe(384);
    await scrollThread(32);
    await chat.leave();
    await chat.back();
    expect(threadLog().scrollTop).toBe(32);
  });

  it.each([
    { cached: true, scroll: false },
    { cached: true, scroll: true },
    { cached: false, scroll: false },
    { cached: false, scroll: true },
  ])(
    "keeps the reading place across a return to chat while the watch catches up (cached $cached, scrolled $scroll)",
    async ({ cached, scroll }) => {
      tallThread();
      measureThread();
      const chatId = `return-${cached}-${scroll}`;
      const snapshot: ChatUpdate = {
        messages: [
          message(1, "user"),
          message(2, "assistant"),
          message(3, "user"),
          message(4, "assistant"),
        ],
        partial: null,
        running: false,
        stopped: null,
        cutOff: false,
        checking: false,
        waiting: null,
        seenUpTo: 4,
      };
      const again = Promise.withResolvers<(update: ChatUpdate) => void>();
      let first = true;
      const { router, markRead } = await opened(
        chatId,
        undefined,
        async (id, _after, push) => {
          if (id === chatId) {
            if (first) {
              first = false;
              push(snapshot);
            } else {
              again.resolve(push);
            }
          }
          return await Promise.withResolvers<never>().promise;
        }
      );
      const go = async (id: string) => {
        await act(async () => {
          await router.navigate({
            to: "/chats/$chatId",
            params: { chatId: id },
          });
        });
        await settled();
      };
      await scrollThread(416);
      await go("chat-b");
      if (!cached) {
        // The view was evicted, and the saved question is in the last frame.
        forgetKeptViews();
      }
      await go(chatId);
      const push = await again.promise;
      if (!cached) {
        act(() => {
          push({
            ...snapshot,
            messages: snapshot.messages.slice(0, 2),
            more: true,
          });
        });
        await settled();
      }
      expect(threadLog().scrollTop).toBe(cached ? 416 : 1000);
      expect(markRead).toHaveBeenCalledOnce();
      if (scroll) {
        await scrollThread(32);
      }
      act(() => {
        push(
          cached
            ? snapshot
            : { ...snapshot, messages: snapshot.messages.slice(2) }
        );
      });
      await settled();
      expect(markRead).toHaveBeenCalledTimes(2);
      expect(threadLog().scrollTop).toBe(scroll ? 32 : 416);
    }
  );

  it("shows the page a chat is left for before it draws that chat's closed panel, whose thread then waits, for whichever chat is chosen", async () => {
    const { router } = await opened(
      "left",
      undefined,
      async (id, _after, push) => {
        push({
          messages: [
            { ...message(1, "user"), text: `Asked in ${id}` },
            message(2, "assistant"),
          ],
          partial: null,
          running: false,
          stopped: null,
          cutOff: false,
          checking: false,
          waiting: null,
        });
        return await Promise.withResolvers<never>().promise;
      }
    );
    await act(async () => {
      await router.navigate({ to: "/apps" });
    });
    await settled();
    expect(dock.drawn).toStrictEqual([{ open: false, thread: false }]);
    expect(threadLog().textContent).toContain("Asked in left");
    act(() => {
      setActiveChat("other", "chat");
    });
    await settled();
    const log = threadLog();
    expect(log.textContent).toContain("Asked in other");
    act(() => {
      openChat("docked");
    });
    await settled();
    // Opening it only shows what was drawn already.
    expect(threadLog()).toBe(log);
  });

  it("has the thread in the panel at once when it is opened before the page left it time to draw", async () => {
    const chat = await followedThread("early", "running");
    dock.opensAtOnce = true;
    await chat.leave();
    expect(dock.drawn).toStrictEqual([
      { open: false, thread: false },
      { open: true, thread: true },
    ]);
    await chat.answer();
    // It was waited for: its words come one after the other.
    await vi.waitFor(() => {
      expect(threadLog().textContent).toContain("Answer 4");
    });
    expect(chat.markRead).toHaveBeenLastCalledWith("early", 4);
  });

  it("opens the dock at the question when the answer arrived while it was closed", async () => {
    const chat = await followedThread("docked", "running");
    await chat.leave();
    act(() => {
      openChat("docked");
    });
    act(() => {
      closeChat();
    });
    await chat.answer();
    expect(chat.markRead).toHaveBeenLastCalledWith("docked", 3);
    act(() => {
      openChat("docked");
    });
    await settled();
    expect(threadLog().scrollTop).toBe(384);
    expect(chat.markRead).toHaveBeenLastCalledWith("docked", 4);
    const log = threadLog();
    act(() => {
      closeChat();
    });
    expect({
      sameLog: threadLog() === log,
      closedTop: log.scrollTop,
    }).toStrictEqual({ sameLog: true, closedTop: 384 });
    await chat.turn(5, 6);
    act(() => {
      openChat("docked");
    });
    await settled();
    expect({
      reopenedTop: threadLog().scrollTop,
      lastMarkRead: chat.markRead.mock.calls.at(-1),
    }).toStrictEqual({ reopenedTop: 784, lastMarkRead: ["docked", 6] });
  });

  it("waits for the last frame of the opening snapshot before placing and reading the answer", async () => {
    const chat = await followedThread("backlog", "backlog");
    expect(chat.markRead).not.toHaveBeenCalled();
    await chat.answer();
    expect(threadLog().scrollTop).toBe(384);
    expect(chat.markRead.mock.calls).toStrictEqual([["backlog", 4]]);
  });

  it("leaves the reader in place when an answer finishes in the open chat", async () => {
    const chat = await followedThread("reading", "running");
    threadLog().scrollTop = 32;
    await chat.answer();
    expect(threadLog().scrollTop).toBe(32);
    expect(chat.markRead).toHaveBeenLastCalledWith("reading", 4);
  });

  it("brings each question of the person's own into view when it is sent from further up the chat, not the first alone", async () => {
    measureThread();
    const chat = await followedThread("further-up", "answered");
    await askFromFurtherUp("Question 5");
    await vi.waitFor(atEnd);
    const own = document.querySelector<HTMLElement>('[data-message-id^="q:"]');
    expect(own).not.toBeNull();
    await chat.turn(5, 6, own?.dataset.messageId?.slice("q:".length));
    await askFromFurtherUp("Question 7");
    await vi.waitFor(atEnd);
  });

  it("still opens at the unread answer when core failed to mark it read", async () => {
    const chat = await followedThread("offline", "running");
    chat.markRead.mockRejectedValueOnce(new Error("Offline"));
    await chat.answer();
    await chat.leave();
    await chat.back();
    expect(threadLog().scrollTop).toBe(384);
    expect(chat.markRead.mock.calls).toStrictEqual([
      ["offline", 3],
      ["offline", 4],
      ["offline", 4],
    ]);
  });

  it("shows a chat it showed before at once on coming back, never its skeleton, then as core has it now, and forgets it once the person signs out", async () => {
    // Chat A's first watch sends two messages at once; the second waits
    // until the test lets it go, then sends four; any after, nothing.
    let opens = 0;
    const later = Promise.withResolvers<boolean>();
    const { router, markRead } = await opened(
      "chat-a",
      undefined,
      async (chatId, _after, onUpdate) => {
        if (chatId === "chat-a") {
          opens += 1;
          const first = opens === 1;
          await (first ? Promise.resolve() : later.promise);
          if (opens > 2) {
            return await Promise.withResolvers<never>().promise;
          }
          onUpdate({
            messages: first
              ? [message(1, "user"), message(2, "assistant")]
              : [1, 2, 3, 4].map((id) =>
                  message(id, id % 2 === 1 ? "user" : "assistant")
                ),
            partial: null,
            running: false,
            stopped: null,
            cutOff: false,
            checking: false,
            waiting: null,
            worked: [],
            seenUpTo: 2,
          });
        }
        return await Promise.withResolvers<never>().promise;
      }
    );
    const go = async (chatId: string) => {
      await act(async () => {
        await router.navigate({ to: "/chats/$chatId", params: { chatId } });
      });
      await settled();
    };
    // Shown once its thread is drawn.
    await vi.waitFor(() => {
      expect(shows().questions).toStrictEqual(["Question 1"]);
    });
    await go("chat-b");
    await go("chat-a");
    const back = shows();
    // The cached chat was read. The fresh window brings a turn taller than
    // the log. Give happy-dom the geometry the browser would measure.
    tallThread();
    await act(async () => {
      later.resolve(true);
      await later.promise;
    });
    await settled();
    const now = shows();
    expect(document.querySelector('[role="log"]')?.scrollTop).toBe(384);
    expect(markRead.mock.calls).toStrictEqual([
      ["chat-a", 2],
      ["chat-a", 4],
    ]);
    await go("chat-b");
    act(() => {
      forgetActiveChats();
    });
    await go("chat-a");

    expect({ back, now, signedOut: shows() }).toStrictEqual({
      back: { skeleton: false, questions: ["Question 1"] },
      now: { skeleton: false, questions: ["Question 1", "Question 3"] },
      signedOut: { skeleton: true, questions: [] },
    });
  });

  it("says why a read that failed did, with Try again, and gives no box to ask in", async () => {
    await opened("chat-a", async () => {
      await Promise.resolve();
      throw internalErrors.create("internal.unexpected");
    });

    expect({
      tryAgain: buttonNamed("Try again") !== undefined,
      box: box(),
    }).toStrictEqual({ tryAgain: true, box: null });
  });

  it("is not found for a chat core has none of for the person, with no box to ask in", async () => {
    await opened("chat-gone", async () => {
      await Promise.resolve();
      throw agentErrors.create("agent.chat_not_found");
    });

    expect({
      notFound: document.body.textContent.includes("This page is not here"),
      box: box(),
    }).toStrictEqual({ notFound: true, box: null });
  });

  it("shows the open chat's new name at its head, given in the sidebar or on another device, as core pushes it", async () => {
    const { listChanged } = await opened("chat-a");
    await settled();
    listChanged({ ...summaryOf("chat-a"), title: "Named on a phone" });

    expect(seen.chat?.summary?.title).toBe("Named on a phone");
  });

  it("keeps a new name core pushed while the open chat was being read, whatever that read answers", async () => {
    const before = Promise.withResolvers<ChatSummary>();
    const renamed = { ...summaryOf("chat-a"), title: "Named on a phone" };
    const { listChanged } = await opened(
      "chat-a",
      async () => await before.promise
    );
    listChanged(renamed);
    await settled();
    await act(async () => {
      before.resolve(summaryOf("chat-a"));
      await before.promise;
    });
    await settled();

    expect(seen.chat?.summary?.title).toBe("Named on a phone");
  });

  it("shows a new name core pushed at the head while the chat's own read is still on its way", async () => {
    // The route's read answers with the old name; the chat's own doesn't yet.
    let reads = 0;
    const { listChanged } = await opened("chat-a", async (id) => {
      reads += 1;
      return await (reads === 1
        ? Promise.resolve(summaryOf(id))
        : Promise.withResolvers<ChatSummary>().promise);
    });
    listChanged({ ...summaryOf("chat-a"), title: "Named on a phone" });
    await settled();

    expect(headTitle().words).toBe("Named on a phone");
  });

  it("shows the name the page loaded, not one the list had from before the connection dropped", async () => {
    let reads = 0;
    const { listChanged, listAgain } = await opened("chat-a", async (id) => {
      reads += 1;
      return await (reads === 1
        ? Promise.resolve({ ...summaryOf(id), title: "Renamed meanwhile" })
        : Promise.withResolvers<ChatSummary>().promise);
    });
    // Older than the list's first page: core said it once, then the connection dropped.
    const old = { ...summaryOf("chat-a"), lastAt: "2026-01-01T09:00:00.000Z" };
    const newer = Array.from({ length: chatListPage }, (_, at) =>
      summaryOf(`newer-${at}`)
    );
    listAgain(newer);
    listChanged(old);
    const said = headTitle().words;
    listAgain(newer);
    await settled();

    expect({ said, now: headTitle().words }).toStrictEqual({
      said: old.title,
      now: "Renamed meanwhile",
    });
  });

  it("reads the open chat's name again after the connection dropped", async () => {
    let title = "Old";
    const { listAgain } = await opened("chat-a", async (id) => {
      await Promise.resolve();
      return { ...summaryOf(id), title };
    });
    // Renamed on another device while the connection was gone, and past the list's first page.
    title = "Named on a phone";
    listAgain(
      Array.from({ length: chatListPage }, (_, at) => summaryOf(`newer-${at}`))
    );
    await settled();

    expect(headTitle().words).toBe("Named on a phone");
  });

  it("never gives the chat open now a name core took for another one", async () => {
    const { router } = await opened("chat-a");
    // A rename of chat A, answered once B's page is open.
    const renameA = seen.chat?.retitle;
    await act(async () => {
      await router.navigate({
        to: "/chats/$chatId",
        params: { chatId: "chat-b" },
      });
    });
    await settled();
    act(() => {
      renameA?.("chat-a", "Renamed A");
    });
    await settled();

    expect(seen.chat?.summary?.title).toBe("Chat chat-b");
  });

  it("offers Plan mode only in an App's chat: a chat about nothing in particular asks as it is", async () => {
    await opened("chat-a");
    await settled();

    expect(
      [...(box()?.closest("form")?.querySelectorAll("button") ?? [])].map(
        (each) => wordsOf(each) || each.getAttribute("aria-label")
      )
    ).toStrictEqual(["Add", "Dictate", "Send"]);
  });

  it("shows an App's chat its mode and its plan to approve on the chat's own page too, and reviews the plan on the App's, beside the same chat", async () => {
    const about = { kind: "app", id: "desk" } as const;
    const { asked, router } = await opened(
      "chat-a",
      undefined,
      async (_chatId, _after, onUpdate) => {
        onUpdate({
          messages: [
            message(1, "user"),
            {
              id: 2,
              role: "assistant",
              text: "",
              code: [],
              tools: [],
              end: "done",
              at: "2026-11-01T08:01:00.000Z",
              appPlan: {
                callId: "call-plan",
                title: "Late board",
                markdown: "A board of late tasks.",
              },
            },
          ],
          partial: null,
          running: false,
          stopped: null,
          cutOff: false,
          checking: false,
          waiting: null,
          worked: [],
          binding: {
            about,
            mode: "plan",
            plan: {
              callId: "call-plan",
              state: "pending",
              revision: 4,
              changed: [],
            },
          },
        });
        return await Promise.withResolvers<never>().promise;
      }
    );
    await vi.waitFor(async () => {
      await settled();
      expect(buttonNamed("Approve")).toBeDefined();
    });
    const mode = buttonNamed("Plan");
    const on = mode?.getAttribute("aria-pressed");
    await press(mode);
    await press(
      [
        ...document.querySelectorAll<HTMLElement>('[role="menuitemradio"]'),
      ].find((each) => each.getAttribute("aria-checked") === "false")
    );
    await settled();
    await press(buttonNamed("Approve"));
    await settled();
    // The chat was closed beside pages, and full screen when last open.
    act(() => {
      expandChat(true);
      closeChat();
    });
    await press(buttonNamed("Review"));
    await settled();

    expect({
      on,
      asked,
      at: router.state.location.pathname,
      beside: activeChat(slotOf(about)),
      // Where it is approved, beside the plan.
      chat: chatLaidOut(),
    }).toStrictEqual({
      on: "true",
      asked: ["setMode chat-a default", "approvePlan chat-a call-plan 4"],
      at: "/apps/desk",
      beside: "chat-a",
      chat: { open: true, expanded: false },
    });
  });

  it("reviews a new App's plan on the New app page, beside the same chat, and a workflow's alone in a sheet here", async () => {
    let send: ((update: ChatUpdate) => void) | undefined;
    const planned = {
      callId: "call-plan",
      parts: [
        { kind: "workflow" as const, name: "Digest", does: "Open questions." },
      ],
      who: "Just me",
    };
    const { router } = await opened(
      "chat-a",
      undefined,
      async (_chatId, _after, onUpdate) => {
        send = onUpdate;
        onUpdate(holding(1, planned));
        return await Promise.withResolvers<never>().promise;
      }
    );
    await vi.waitFor(async () => {
      await settled();
      expect(buttonNamed("Review")).toBeDefined();
    });
    await press(buttonNamed("Review"));
    const workflow = {
      sheet: document
        .querySelector('[role="dialog"]')
        ?.textContent.includes("Just me"),
      at: router.state.location.pathname,
    };
    await press(buttonLabelled("Close"));
    act(() => {
      closeChat();
      send?.(
        holding(2, {
          ...planned,
          callId: "call-again",
          parts: [{ kind: "app", name: "Desk", does: "Open questions." }],
          markdown: "A desk of questions.",
        })
      );
    });
    await settled();
    await press(buttonNamed("Review"));
    await settled();

    expect({
      workflow,
      at: router.state.location.href,
      beside: activeChat(newAppSlot),
      chat: chatLaidOut(),
    }).toStrictEqual({
      workflow: { sheet: true, at: "/chats/chat-a" },
      at: "/apps/new?chat=chat-a",
      beside: "chat-a",
      chat: { open: true, expanded: false },
    });
  });

  it.each([
    [
      "Build it, once the agent has it",
      { built: { plan: "call-plan" } },
      null,
      ["build chat-a call-plan", "askAgain chat-a openai/gpt-5"],
    ],
    [
      "a question in a chat about an App",
      {},
      { kind: "app", id: "desk" } as const,
      ["askAgain chat-a openai/gpt-5"],
    ],
    [
      "a question asked into Build it's turn, in a chat about nothing",
      {},
      null,
      ["askAgain chat-a openai/gpt-5"],
    ],
  ])(
    "leaves asking again to core, which holds it to what it might change: %s",
    async (_what, more, about, expected) => {
      const { asked } = await opened(
        "chat-a",
        undefined,
        async (_chatId, _after, onUpdate) => {
          onUpdate({
            messages: [
              {
                id: 1,
                role: "user",
                text: "Build it",
                at: "2026-11-01T09:00:00.000Z",
                ...more,
              },
            ],
            partial: null,
            running: false,
            stopped: { code: "agent.failed", message: "Core's English." },
            cutOff: false,
            checking: false,
            waiting: null,
            worked: [],
            binding: { about, mode: "default", plan: null },
            // What waits, read: nothing.
            waits: { at: 1, waiting: [], more: {}, refused: [] },
          });
          return await Promise.withResolvers<never>().promise;
        }
      );
      await vi.waitFor(async () => {
        await settled();
        expect(againUnderStop()).toBeDefined();
      });
      await press(againUnderStop());
      await settled();

      expect(asked).toStrictEqual(expected);
    }
  );

  it("takes a question while the answer is written, in one button: Stop in an empty box, Send in its place once something is typed", async () => {
    const { asked } = await opened("chat-a", undefined, answeringWithQueued);
    await settled();
    const atRest = offered();
    await typed("Spain?");
    const withText = offered();
    await sent();

    expect({
      atRest,
      withText,
      asked,
      // Taken while the answer is still written: the box empty for the next.
      box: box()?.textContent,
      stillWriting: offered(),
    }).toStrictEqual({
      atRest: { stop: true, send: false, working: true },
      withText: { stop: false, send: true, working: false },
      asked: ["send chat-a Spain?"],
      box: "",
      stillWriting: { stop: true, send: false, working: true },
    });
  });

  it("gives the text the focus when the keys press Stop, which goes as the answer stops", async () => {
    await opened("chat-a", undefined, answeringWithQueued);
    await settled();
    const stop = buttonLabelled("Stop");
    act(() => {
      stop?.focus();
      // As the keys press it: a click with no pointer count (`detail` 0).
      stop?.click();
    });
    await settled();

    expect(document.activeElement).toBe(box());
  });

  it("draws a question sent while the answer is written once, as queued, before and after core queues it", async () => {
    const taken = Promise.withResolvers<boolean>();
    let update: ((next: ChatUpdate) => void) | undefined;
    await opened(
      "chat-a",
      undefined,
      async (_chatId, _after, onUpdate) => {
        await Promise.resolve();
        update = onUpdate;
        onUpdate(answering([]));
        return await Promise.withResolvers<never>().promise;
      },
      async () => {
        await taken.promise;
      }
    );
    await settled();
    await typed("Spain?");
    await sent();
    // The thread, drawn once a chat is shown.
    await vi.waitFor(async () => {
      await settled();
      expect(document.body.textContent).toContain("Spain?");
    });
    const onItsWay = drawn();
    const before = rowOf("Spain?");
    await act(async () => {
      const key = questionsIn("chat-a").at(-1)?.key;
      update?.(
        answering([
          { id: "8", text: "Spain?", ...(key === undefined ? {} : { key }) },
        ])
      );
      taken.resolve(true);
      await taken.promise;
    });
    await settled();

    expect({
      onItsWay,
      queuedByCore: drawn(),
      // The very same row, so a picture in it isn't drawn anew.
      same: before !== undefined && rowOf("Spain?") === before,
      hidden: hoverOnly("Queued"),
    }).toStrictEqual({
      onItsWay: [expect.stringContaining("Queued")],
      queuedByCore: [expect.stringContaining("Queued")],
      same: true,
      hidden: true,
    });
  });

  it("says a question queued or asked while a change waits is answered once the person decides, with no Send now", async () => {
    const hint = "This is answered once you decide on the change.";
    // The step that holds the change, which waits for the person.
    const waits: ChatWaits = {
      at: 1,
      waiting: [
        {
          kind: "step",
          item: {
            step: "call-1",
            calls: [{ id: crypto.randomUUID(), state: "waiting" }],
          },
        },
      ],
      more: {},
      refused: [],
    };
    const asked: ChatMessage = {
      id: 1,
      role: "user",
      text: "France?",
      at: "2026-11-01T08:00:00.000Z",
    };
    const held: ChatMessage = {
      id: 2,
      role: "assistant",
      text: "",
      code: [{ callId: "call-1", code: "return 1;", description: "" }],
      tools: [],
      end: "done",
      at: "2026-11-01T08:00:01.000Z",
    };
    let update: ((next: ChatUpdate) => void) | undefined;
    await opened("chat-a", undefined, async (_chatId, _after, onUpdate) => {
      await Promise.resolve();
      update = onUpdate;
      // Its round still runs beside the change, Germany? queued into it.
      onUpdate({
        ...answering([{ id: "7", text: "Germany?" }]),
        messages: [asked, held],
        partial: null,
        waits,
      });
      return await Promise.withResolvers<never>().promise;
    });
    await settled();
    const queued = {
      row: drawn("Germany?"),
      sendNow: buttonNamed("Send now") !== undefined,
      // Shown without a hover too: not in the footer that shows only then.
      hidden: hoverOnly(hint),
    };
    // The round ended: Germany? is asked, and waits on the decision.
    await act(async () => {
      update?.({
        ...answering([]),
        messages: [
          {
            id: 3,
            role: "user",
            text: "Germany?",
            at: "2026-11-01T08:00:02.000Z",
          },
        ],
        partial: null,
        running: false,
      });
      await Promise.resolve();
    });
    await settled();

    expect({
      queued,
      asked: drawn("Germany?"),
      askedHidden: hoverOnly(hint),
    }).toStrictEqual({
      queued: {
        row: [expect.stringContaining(hint)],
        sendNow: false,
        hidden: false,
      },
      asked: [expect.stringContaining(hint)],
      askedHidden: false,
    });
  });

  it.each([
    ["waiting", true],
    ["sending", false],
    ["done", false],
    ["declined", false],
    ["failed", false],
    ["unknown", false],
  ] as const)(
    "says the step that holds a change waits for the person only while connect's record says it waits: %s",
    async (state, waiting) => {
      const id = crypto.randomUUID();
      const update: ChatUpdate = {
        ...answering([]),
        messages: [
          {
            id: 1,
            role: "user",
            text: "Put the call-back in my calendar.",
            at: "2026-11-01T08:00:00.000Z",
          },
          {
            id: 2,
            role: "assistant",
            text: "",
            code: [{ callId: "call-1", code: "return 1;", description: "" }],
            tools: [],
            end: "done",
            at: "2026-11-01T08:00:01.000Z",
          },
          // Core keeps the step's result as it holds the change: the run
          // waits on in pi's round, on its person's decision.
          {
            id: 3,
            role: "result",
            callId: "call-1",
            text: '{"pending":{"id":"held"}}',
            failed: false,
            at: "2026-11-01T08:00:09.000Z",
          },
        ],
        // The call its code held, recorded once, as it was held.
        tools: [
          {
            id: 1,
            callId: "call-1",
            method: "connections.call",
            target: null,
            summary: {},
            outcome: "pending",
            reason: null,
            at: "2026-11-01T08:00:01.000Z",
          },
        ],
        partial: null,
        running: false,
        // Core still lists the step until the chat hears the decision.
        waits: {
          at: 1,
          waiting: [
            {
              kind: "step",
              item: { step: "call-1", calls: [{ id, state }] },
            },
          ],
          more: {},
          refused: [],
        },
      };
      await opened("chat-a", undefined, async (_chatId, _after, onUpdate) => {
        await Promise.resolve();
        onUpdate(update);
        return await Promise.withResolvers<never>().promise;
      });
      await settled();

      expect(
        document.body.textContent.includes("Waiting for you")
      ).toStrictEqual(waiting);
    }
  );

  it("shows what was queued under the stop as not answered after Stop, the box with no words left as it was, a file in its tray kept", async () => {
    let update: ((next: ChatUpdate) => void) | undefined;
    const { asked } = await opened(
      "chat-a",
      undefined,
      async (_chatId, _after, onUpdate) => {
        await Promise.resolve();
        update = onUpdate;
        onUpdate(answering([{ id: "7", text: "Germany?" }]));
        return await Promise.withResolvers<never>().promise;
      }
    );
    await settled();
    const attach = async (file: File) => {
      await act(async () => {
        seen.chat?.composer.onAttach?.([file]);
        await Promise.resolve();
      });
      await settled();
    };
    // A picture over the box is a question without words: Send takes Stop's
    // place, until it is taken off.
    await attach(new File(["image"], "roof.png", { type: "image/png" }));
    const withPicture = offered();
    act(() => {
      buttonLabelled("Remove roof.png")?.click();
    });
    await settled();
    const stoppable = offered();
    act(() => {
      buttonLabelled("Stop")?.click();
    });
    await settled();
    await attach(new File(["a,b"], "rows.csv"));
    // Core stops the answer and keeps what was queued, not answered.
    await act(async () => {
      update?.({
        ...answering([]),
        messages: [
          ...answering([]).messages,
          {
            id: 2,
            role: "assistant",
            text: "Paris",
            code: [],
            tools: [],
            end: "cancelled",
            at: "2026-11-01T08:00:01.000Z",
          },
          {
            id: 3,
            role: "unanswered",
            text: "Germany?",
            at: "2026-11-01T08:00:02.000Z",
          },
        ],
        partial: null,
        running: false,
      });
      await Promise.resolve();
    });
    await settled();
    const kept = [...document.querySelectorAll('[data-slot="message"]')].find(
      (row) => row.textContent.includes("Germany?")
    );

    expect({
      withPicture,
      stoppable,
      asked,
      kept: kept?.textContent.endsWith("Not answered"),
      box: box()?.textContent,
      files: seen.box?.files.map(({ name }) => name),
    }).toStrictEqual({
      withPicture: { stop: false, send: true, working: false },
      stoppable: { stop: true, send: false, working: true },
      asked: ["cancel chat-a"],
      kept: true,
      box: "",
      files: ["rows.csv"],
    });
  });

  it.each([
    { tool: "proposeRoutine", kind: "routine" as const },
    { tool: "webSearch", kind: "webSearch" as const },
  ])(
    "never says the $tool step stopped while its card waits for a yes",
    async ({ tool, kind }) => {
      await opened("chat-a", undefined, async (_chatId, _after, onUpdate) => {
        await Promise.resolve();
        const routine = {
          id: "7d0c1c1e-0f3f-4e5e-9d5e-0d6c4f3a2b10",
          teammateId: teammateIdSchema.parse(
            "tm_7d0c1c1e-0f3f-4e5e-9d5e-0d6c4f3a2b11"
          ),
          name: "Morning inbox",
          task: "Sum up what came in.",
          days: "daily" as const,
          time: "08:00",
          timeZone: null,
        };
        onUpdate({
          ...answering([]),
          messages: [
            ...answering([]).messages,
            {
              id: 2,
              role: "assistant",
              text: "",
              code: [],
              tools: [{ callId: "ask", tool, codeBefore: 0, input: {} }],
              at: "2026-11-01T08:01:00.000Z",
              end: "done",
            },
          ],
          partial: null,
          running: false,
          waits: {
            at: 1,
            waiting: [
              kind === "routine"
                ? {
                    kind,
                    item: { id: "ask-1", act: "make", was: null, routine },
                  }
                : { kind, item: { id: "ask-1", queries: ["NAVO"] } },
            ],
            more: {},
            refused: [],
          },
        });
        return await Promise.withResolvers<never>().promise;
      });
      await settled();
      for (const button of document.querySelectorAll<HTMLElement>(
        'button[aria-expanded="false"]'
      )) {
        if (/Worked|Propos|Search/u.test(button.textContent)) {
          // oxlint-disable-next-line no-await-in-loop -- one press after the other, as a person does
          await press(button);
        }
      }
      await settled();
      expect(document.body.textContent).toContain("Waiting for you");
      expect(document.body.textContent).not.toContain("Stopped");
    }
  );

  it("shows each public query verbatim and approves only the waiting search by ID", async () => {
    const queries = ["Attio  pricing", "NAVO news"];
    const { asked } = await opened(
      "chat-a",
      undefined,
      async (_chatId, _after, onUpdate) => {
        await Promise.resolve();
        onUpdate({
          ...answering([]),
          partial: null,
          running: false,
          waits: {
            at: 1,
            waiting: [
              {
                kind: "webSearch",
                item: { id: "search-1", queries, freshness: "week" },
              },
            ],
            more: {},
            refused: [],
          },
        });
        return await Promise.withResolvers<never>().promise;
      }
    );
    await settled();
    const card = document.querySelector('[aria-label="Review web search"]');
    expect({
      queries: Array.from(
        card?.querySelectorAll("bdi") ?? [],
        (node) => node.textContent
      ),
      week: card?.textContent.includes("Past week"),
      stop: offered().stop,
    }).toStrictEqual({ queries, week: true, stop: true });
    await press(buttonNamed("Search the web"));
    expect(asked).toStrictEqual(["search chat-a search-1 true"]);
  });

  it.each([
    {
      where: "its Soul's chat, the rest of its brief one press away",
      with: {},
      soul: [],
      line: "Morning inbox",
    },
    {
      where: "any other chat, with its Soul and whole where core says so",
      with: { soul: "Finn", whole: true as const },
      soul: ["Finn"],
      line: "Morning inbox · Finn",
    },
  ])(
    "shows a routine proposed in $where, keeps it on a yes at the page's own time, and then says so in one line",
    async ({ with: named, soul, line }) => {
      const ask = {
        id: "ask-1",
        act: "make" as const,
        ...named,
        was: null,
        routine: {
          id: "routine-1",
          teammateId: teammateIdSchema.parse(`tm_${crypto.randomUUID()}`),
          name: "Morning inbox",
          task: "What came in overnight, so you start calm.\n\nSteps: read the inbox.",
          days: "weekdays" as const,
          time: "08:00",
          timeZone: null,
        },
      };
      let update: ((next: ChatUpdate) => void) | undefined;
      const { asked } = await opened(
        "chat-a",
        undefined,
        async (_chatId, _after, onUpdate) => {
          await Promise.resolve();
          update = onUpdate;
          onUpdate({
            ...answering([]),
            partial: null,
            running: false,
            waits: {
              at: 1,
              waiting: [{ kind: "routine", item: ask }],
              more: {},
              refused: [],
            },
          });
          return await Promise.withResolvers<never>().promise;
        }
      );
      await settled();
      const card = document.querySelector('[aria-label="New routine"]');
      const factsShown = () =>
        Array.from(
          card?.querySelectorAll("dd") ?? [],
          (node) => node.textContent
        );
      const facts = factsShown();
      const folded = !("whole" in named);
      if (folded) {
        await press(buttonNamed("Show more"));
      }
      const brief = factsShown().at(-1);
      const { stop } = offered();
      await press(buttonNamed("Create"));
      await act(async () => {
        update?.({
          ...answering([]),
          messages: [
            {
              id: 2,
              role: "assistant",
              text: "",
              code: [],
              tools: [
                {
                  callId: "call-1",
                  tool: "proposeRoutine",
                  codeBefore: 0,
                  input: {},
                },
                {
                  callId: "call-2",
                  tool: "proposeRoutine",
                  codeBefore: 0,
                  input: {},
                },
              ],
              end: "done",
              at: "2026-11-01T08:00:01.000Z",
            },
            {
              id: 3,
              role: "result",
              callId: "call-1",
              text: "They said yes.",
              failed: false,
              routine: { ...ask, yes: true },
              at: "2026-11-01T08:00:09.000Z",
            },
            {
              id: 4,
              role: "result",
              callId: "call-2",
              text: "They said no.",
              failed: false,
              routine: { ...ask, id: "ask-2", yes: false },
              at: "2026-11-01T08:00:09.500Z",
            },
            {
              id: 5,
              role: "assistant",
              text: "I'll do that.",
              code: [],
              tools: [],
              end: "done",
              at: "2026-11-01T08:00:10.000Z",
            },
          ],
          partial: null,
          running: false,
          waits: { at: 2, waiting: [], more: {}, refused: [] },
        });
        await Promise.resolve();
      });
      await settled();

      expect({ facts, brief, stop }).toStrictEqual({
        facts: [
          ask.routine.name,
          ...soul,
          "Weekdays at 08:00",
          folded
            ? "What came in overnight, so you start calm.Show more"
            : ask.routine.task,
        ],
        brief: `${ask.routine.task}${folded ? "Show less" : ""}`,
        stop: true,
      });
      expect(asked).toStrictEqual([
        `routine chat-a ask-1 true ${Intl.DateTimeFormat().resolvedOptions().timeZone}`,
      ]);
      expect(
        Array.from(
          document.querySelectorAll('[data-slot="chat-note"]'),
          wordsOf
        )
      ).toStrictEqual([
        `Routine created: ${line} · Weekdays at 08:00`,
        "Request declined",
      ]);
      expect(document.querySelector('[aria-label="New routine"]')).toBeNull();
    }
  );

  it("shows of a change to a routine only what becomes different, and keeps the card where the yes is refused, until a no", async () => {
    const was = {
      id: "routine-1",
      teammateId: teammateIdSchema.parse(`tm_${crypto.randomUUID()}`),
      name: "Morning inbox",
      task: "Sum up what came in overnight.",
      days: "weekdays" as const,
      time: "08:00",
      timeZone: Intl.DateTimeFormat().resolvedOptions().timeZone,
    };
    const change = (id: string, to: object) => ({
      kind: "routine" as const,
      item: { id, act: "change" as const, was, routine: { ...was, ...to } },
    });
    const answers = [teammateErrors.create("teammate.not_found")];
    const { asked } = await opened(
      "chat-a",
      undefined,
      async (_chatId, _after, onUpdate) => {
        await Promise.resolve();
        onUpdate({
          ...answering([]),
          partial: null,
          running: false,
          waits: {
            at: 1,
            waiting: [
              change("ask-1", { time: "09:30" }),
              change("ask-2", { task: "Sum it up, and send it to Ben." }),
            ],
            more: {},
            refused: [],
          },
        });
        return await Promise.withResolvers<never>().promise;
      },
      async () => {
        await Promise.resolve();
        const refused = answers.shift();
        if (refused !== undefined) {
          throw refused;
        }
      }
    );
    await settled();
    const facts = changeCards().map((card) =>
      Array.from(card.querySelectorAll("dt, dd"), (node) => node.textContent)
    );
    await press(buttonNamed("Save"));
    await settled();
    const refused = changeCards().map(
      (card) => card.querySelectorAll('[role="alert"]').length
    );
    await press(buttonNamed("Decline"));

    expect(facts).toStrictEqual([
      ["When", "Weekdays at 09:30"],
      ["Task", "Sum it up, and send it to Ben."],
    ]);
    expect(refused).toStrictEqual([1, 0]);
    expect(asked).toStrictEqual([
      `routine chat-a ask-1 true ${was.timeZone}`,
      `routine chat-a ask-1 false ${was.timeZone}`,
    ]);
  });

  it("offers Stop while the answer waits on the person's decision on a change, in an empty box, Send in its place while something is typed: pressed, the answer ends and the change reads declined", async () => {
    const id = crypto.randomUUID();
    // The answer's run waits on the change its step holds: not working,
    // as core says, and not ended.
    const parked = (
      state: ChatHeldStep["calls"][number]["state"]
    ): ChatUpdate => ({
      ...answering([]),
      messages: [
        {
          id: 1,
          role: "user",
          text: "Put the call-back in my calendar.",
          at: "2026-11-01T08:00:00.000Z",
        },
        {
          id: 2,
          role: "assistant",
          text: "",
          code: [{ callId: "call-1", code: "return 1;", description: "" }],
          tools: [],
          end: "done",
          at: "2026-11-01T08:00:01.000Z",
        },
        {
          id: 3,
          role: "result",
          callId: "call-1",
          text: '{"pending":{"id":"held"}}',
          failed: false,
          at: "2026-11-01T08:00:09.000Z",
        },
      ],
      partial: null,
      running: false,
      waits: {
        at: state === "waiting" ? 1 : 2,
        waiting: [
          { kind: "step", item: { step: "call-1", calls: [{ id, state }] } },
        ],
        more: {},
        refused: [],
      },
    });
    let update: ((next: ChatUpdate) => void) | undefined;
    const { asked } = await opened(
      "chat-a",
      undefined,
      async (_chatId, _after, onUpdate) => {
        await Promise.resolve();
        update = onUpdate;
        onUpdate(parked("waiting"));
        return await Promise.withResolvers<never>().promise;
      }
    );
    await settled();
    const empty = offered();
    await typed("Also add Cleo.");
    const withText = offered();
    await cleared();
    act(() => {
      buttonLabelled("Stop")?.click();
    });
    await settled();
    // Core ends the answer, which declines the change.
    await act(async () => {
      update?.(parked("declined"));
      await Promise.resolve();
    });
    await settled();

    expect({
      empty,
      withText,
      asked,
      after: offered(),
      waiting: document.body.textContent.includes("Waiting for you"),
      declined: document.body.textContent.includes("Cancelled"),
    }).toStrictEqual({
      empty: { stop: true, send: false, working: false },
      withText: { stop: false, send: true, working: false },
      asked: ["cancel chat-a"],
      after: { stop: false, send: true, working: false },
      waiting: false,
      declined: true,
    });
  });

  it("says an answer cut off was, with Continue, which picks its turn up with the model chosen in the box", async () => {
    const { asked } = await opened(
      "chat-a",
      undefined,
      endedAs({ end: "failed", failure: "model.failed" }, true)
    );
    const shown = await endingShown();
    act(() => {
      buttonNamed("Continue")?.click();
    });
    await settled();

    expect({ shown, asked }).toStrictEqual({
      shown: { said: ["The answer was cut off."], ways: ["Continue"] },
      asked: ["continueTurn chat-a openai/gpt-5"],
    });
  });

  it("keeps the model picker in an empty box after a failed model or a cut-off answer that thought, and hides it otherwise", async () => {
    const efforts: Record<string, ModelEfforts> = {
      "openai/gpt-5": { levels: ["low", "medium", "high"], default: "high" },
    };
    const unmount = async () => {
      act(() => {
        root?.unmount();
      });
      await settled();
      document.body.replaceChildren();
      localStorage.clear();
    };

    // Normal finished answer: the empty box stays calm without the picker.
    await opened(
      "chat-done",
      undefined,
      endedAs({ text: "Paris.", end: "done" }, false),
      undefined,
      [],
      undefined,
      { efforts }
    );
    await endingShown();
    const afterDone = modelButton()?.getAttribute("aria-label") ?? null;
    await unmount();

    // Failed answer: the empty box keeps the picker so another model can be picked.
    const failedRun = await opened(
      "chat-failed",
      undefined,
      endedAs({ end: "failed", failure: "model.failed" }, true),
      undefined,
      [],
      undefined,
      { efforts }
    );
    await endingShown();
    const afterFailed = modelButton()?.getAttribute("aria-label") ?? null;
    await act(async () => {
      modelButton()?.click();
      await Promise.resolve();
    });
    const mini = [...document.querySelectorAll('[role="menuitemradio"]')].find(
      (each) => each.textContent?.startsWith("GPT-5-mini")
    );
    await act(async () => {
      if (mini instanceof HTMLElement) {
        mini.click();
      }
      await Promise.resolve();
    });
    act(() => {
      buttonNamed("Continue")?.click();
    });
    await settled();
    await unmount();

    // Cut-off answer without thinking: no thinking level to lower, box stays calm.
    await opened(
      "chat-plain-cutoff",
      undefined,
      endedAs({ text: "Half", end: "cut_off" }, true),
      undefined,
      [],
      undefined,
      { efforts }
    );
    await endingShown();
    const afterPlainCutOff = modelButton()?.getAttribute("aria-label") ?? null;
    await unmount();

    // Cut-off answer that thought: the empty box keeps the picker so thinking
    // can be lowered before Continue.
    const cutOffRun = await opened(
      "chat-thought-cutoff",
      undefined,
      endedAs(
        {
          text: "Half",
          end: "cut_off",
          reasoning: { text: "Thought hard.", ms: 6000 },
        },
        true
      ),
      undefined,
      [],
      undefined,
      { efforts }
    );
    await endingShown();
    const afterThoughtCutOff =
      modelButton()?.getAttribute("aria-label") ?? null;
    await act(async () => {
      modelButton()?.click();
      await Promise.resolve();
    });
    const gpt5 = [
      ...document.querySelectorAll('[data-slot="dropdown-menu-sub-trigger"]'),
    ].find((each) => each.textContent?.startsWith("GPT-5"));
    await act(async () => {
      if (gpt5 instanceof HTMLElement) {
        gpt5.click();
      }
      await Promise.resolve();
    });
    const low = [...document.querySelectorAll('[role="menuitemradio"]')].find(
      (each) => each.textContent?.startsWith("Low")
    );
    await act(async () => {
      if (low instanceof HTMLElement) {
        low.click();
      }
      await Promise.resolve();
    });
    act(() => {
      buttonNamed("Continue")?.click();
    });
    await settled();

    expect({
      afterDone,
      afterFailed,
      failedAsked: failedRun.asked,
      afterPlainCutOff,
      afterThoughtCutOff,
      cutOffAsked: cutOffRun.asked,
    }).toStrictEqual({
      afterDone: null,
      afterFailed: "Model: GPT-5, thinking high. Change model or thinking",
      failedAsked: ["continueTurn chat-failed openai/gpt-5-mini"],
      afterPlainCutOff: null,
      afterThoughtCutOff:
        "Model: GPT-5, thinking high. Change model or thinking",
      cutOffAsked: ["continueTurn chat-thought-cutoff openai/gpt-5 low"],
    });
  });

  it("says why core stopped a turn mid-step, after the thread, with Continue and no Ask again; that it was cut off where core says nothing more", async () => {
    // The turn's step was under way when core stopped it: no answer failed.
    const midStep: Partial<ChatMessage> = {
      text: "Let me look.",
      code: [{ callId: "call-1", code: "return 1;", description: "" }],
    };
    // Core's code for why, which the page says in its own words.
    const overdue = "This answer took too long, so it was stopped.";
    const shownFor = async (stopped: ChatStop | null) => {
      const { asked } = await opened(
        "chat-a",
        undefined,
        endedAs(midStep, true, stopped)
      );
      const inAnswer = await endingShown();
      const said = [...document.querySelectorAll('[role="alert"]')]
        .map((alert) => wordsOf(alert))
        .filter((words) =>
          [overdue, "The answer was cut off."].includes(words)
        );
      act(() => {
        buttonNamed("Continue")?.click();
      });
      await settled();
      act(() => {
        root?.unmount();
      });
      await settled();
      document.body.replaceChildren();
      return { inAnswer, said, asked };
    };

    expect({
      overdue: await shownFor({
        code: "agent.turn_overdue",
        message: "Core's English.",
      }),
      unsaid: await shownFor(null),
    }).toStrictEqual({
      overdue: {
        inAnswer: { said: [], ways: [] },
        said: [overdue],
        asked: ["continueTurn chat-a openai/gpt-5"],
      },
      unsaid: {
        inAnswer: { said: [], ways: [] },
        said: ["The answer was cut off."],
        asked: ["continueTurn chat-a openai/gpt-5"],
      },
    });
  });

  it("asks a stopped question again with Try again or Ask again, but offers neither while a change still waits, whatever stopped the turn", async () => {
    const heldUnheard = "Something went wrong, so the answer stopped.";
    const notCancelled =
      "The change that was waiting couldn't be cancelled. Try again.";
    const unchecked =
      "Grasp couldn't check your access just now, so the answer stopped.";
    /**
     * The page on an answer that stopped as `code` says (none: core said
     * nothing, as after a restart), with the step that holds a change as
     * connect's record has its call (none: no step holds one; unread: what
     * waits not read yet; refused: the step couldn't be read).
     */
    const shownFor = async (
      code: string | null,
      state: "waiting" | "done" | null | "unread" | "refused" | "searchRefused"
    ) => {
      const { asked } = await opened(
        "chat-a",
        undefined,
        async (chatId, after, onUpdate) =>
          await endedAs(
            { text: "Let me put it in." },
            false,
            code === null ? null : { code, message: "Core's English." }
          )(chatId, after, (update) => {
            const { waits: _read, ...unread } = update;
            if (state === null || state === "unread") {
              onUpdate(state === null ? update : unread);
              return;
            }
            if (state === "refused" || state === "searchRefused") {
              onUpdate({
                ...update,
                waits: {
                  at: 1,
                  waiting: [],
                  more: {},
                  refused: [
                    {
                      kind: state === "refused" ? "step" : "webSearch",
                      stop: {
                        code: "agent.erasure_unchecked",
                        message: "Core's English.",
                      },
                    },
                  ],
                },
              });
              return;
            }
            onUpdate({
              ...update,
              waits: {
                at: 1,
                waiting: [
                  {
                    kind: "step",
                    item: {
                      step: "call-1",
                      calls: [{ id: crypto.randomUUID(), state }],
                    },
                  },
                ],
                more: {},
                refused: [],
              },
            });
          })
      );
      await endingShown();
      const lines = [...document.querySelectorAll('[role="alert"]')].filter(
        (alert) =>
          [heldUnheard, notCancelled, unchecked].includes(wordsOf(alert))
      );
      const said = lines.map((alert) => wordsOf(alert));
      // The way on beside the stop's line, not another failure's on the page.
      const tryAgain = [
        ...(lines[0]
          ?.closest('[data-slot="chat-note"]')
          ?.parentElement?.querySelectorAll("button") ?? []),
      ].find((button) => wordsOf(button) === "Try again");
      // The answer's own Ask again, offered on the last answer.
      const askAgain =
        document.querySelector('[aria-label="Ask again"]') !== null;
      act(() => {
        tryAgain?.click();
      });
      await settled();
      act(() => {
        root?.unmount();
      });
      await settled();
      document.body.replaceChildren();
      // The question asked again is on its way for good here (the watch
      // never sends it back): not the next test's.
      act(() => {
        forgetChatQuestions("chat-a");
      });
      return { said, tryAgain: tryAgain !== undefined, askAgain, asked };
    };
    const neither = { tryAgain: false, askAgain: false, asked: [] };
    const both = {
      tryAgain: true,
      askAgain: true,
      asked: ["askAgain chat-a openai/gpt-5"],
    };

    expect({
      unheard: await shownFor("agent.held_unheard", "waiting"),
      notCancelled: await shownFor("agent.held_not_cancelled", "waiting"),
      unsaid: await shownFor(null, "waiting"),
      decided: await shownFor("agent.held_unheard", "done"),
      other: await shownFor("agent.turn_unchecked", null),
      // Before core sent what waits: none offered, as one may wait.
      unread: await shownFor("agent.turn_unchecked", "unread"),
      // The step couldn't be read (connect out of reach): one may wait.
      refused: await shownFor("agent.turn_unchecked", "refused"),
      searchRefused: await shownFor("agent.turn_unchecked", "searchRefused"),
    }).toStrictEqual({
      unheard: { said: [heldUnheard], ...neither },
      notCancelled: { said: [notCancelled], ...neither },
      unsaid: { said: [], ...neither },
      decided: { said: [heldUnheard], ...both },
      other: { said: [unchecked], ...both },
      unread: { said: [unchecked], ...neither },
      refused: { said: [unchecked], ...neither },
      searchRefused: { said: [unchecked], ...neither },
    });
  });

  it("says nothing is cut off under an answer its person stopped, and keeps a rate limit's own words", async () => {
    await opened(
      "chat-a",
      undefined,
      endedAs({ text: "Par", end: "cancelled" }, false)
    );
    const stopped = await endingShown();
    act(() => {
      root?.unmount();
    });
    await settled();
    document.body.replaceChildren();
    await opened(
      "chat-a",
      undefined,
      endedAs({ end: "failed", failure: "model.rate_limited" }, true)
    );
    const rateLimited = await endingShown();

    expect({ stopped, rateLimited }).toStrictEqual({
      stopped: { said: [], ways: ["Ask again"] },
      rateLimited: {
        said: ["The AI model is busy. Try again in a few minutes."],
        ways: ["Try again"],
      },
    });
  });

  it("is not found once core has none of its chat any more, and never selects it again", async () => {
    const selected: (string | undefined)[] = [];
    await opened("chat-gone", undefined, async () => {
      await Promise.resolve();
      throw agentErrors.create("agent.chat_not_found");
    });
    // From here on: each chat the frame's chat is made to show.
    const seenNow = activeChat("chat");
    for (let tick = 0; tick < 5; tick += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one moment after another
      await settled();
      selected.push(activeChat("chat"));
    }

    expect({
      notFound: document.body.textContent.includes("This page is not here"),
      box: box(),
      seenNow,
      selected,
    }).toStrictEqual({
      notFound: true,
      box: null,
      seenNow: undefined,
      selected: [undefined, undefined, undefined, undefined, undefined],
    });
  });
});

/** What can be done with each message, beside its bubble, in order. */
const beside = () =>
  [...document.querySelectorAll('fieldset[aria-label="Message actions"]')].map(
    (group) =>
      [...group.querySelectorAll("button")].map((each) =>
        each.getAttribute("aria-label")
      )
  );

/** The last button of the thread named `name`. */
const lastNamed = (name: string) =>
  [...threadLog().querySelectorAll("button")].findLast(
    (each) => each.getAttribute("aria-label") === name
  );

/** What the menu that is open offers. */
const menu = () =>
  [...document.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
    (item) => ({ item, words: wordsOf(item) })
  );

const chooses = async (words: string) => {
  await press(menu().find((each) => each.words === words)?.item);
};

/** Opens a chat of `messages` with Ada. */
const talk = async (
  id: string,
  messages: ChatMessage[],
  more: Partial<ChatUpdate> = {},
  core?: {
    taking?: () => Promise<void>;
    models?: readonly string[];
    efforts?: Record<string, ModelEfforts>;
    soul?: () => Promise<Soul>;
  }
) => {
  let push: ((update: ChatUpdate) => void) | undefined;
  const result = await opened(
    id,
    undefined,
    async (_id, _after, onUpdate) => {
      push = onUpdate;
      onUpdate({
        ...answering([]),
        partial: null,
        running: false,
        binding: withAda,
        waits: { at: 1, waiting: [], more: {}, refused: [] },
        messages,
        ...more,
      });
      return await Promise.withResolvers<never>().promise;
    },
    core?.taking,
    undefined,
    undefined,
    core
  );
  return {
    ...result,
    push: (update: ChatUpdate) => {
      push?.(update);
    },
  };
};

const twoTurns = [
  message(1, "user"),
  message(2, "assistant"),
  message(3, "user"),
  message(4, "assistant"),
];

const which: ChatAsked["questions"][number] = {
  kind: "choice",
  question: "Which supplier?",
  options: [{ label: "North" }, { label: "Harbor" }],
};

/** A question of the person's, and Ada's answer, which asks `questions` back. */
const askingBack = (
  text: string,
  questions: ChatAsked["questions"]
): ChatMessage[] => [
  message(1, "user"),
  {
    id: 2,
    role: "assistant",
    text,
    code: [],
    tools: [],
    end: "done",
    at: "2026-11-01T08:01:00.000Z",
    asked: { callId: "asks", questions },
  },
];

/** The visible choices to press in the thread, by their words. */
const choices = () =>
  [
    ...threadLog().querySelectorAll<HTMLElement>(
      '[data-slot="bubble"] [data-slot="questionnaire-choice"]'
    ),
  ]
    .filter((choice) => choice.closest("[hidden]") === null)
    .map((choice) => ({ choice, words: wordsOf(choice) }));

/** Runs `run` under fake timers and advances past the 240 ms choice hold. */
const withChoiceHold = async (run: () => void) => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await act(async () => {
      run();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(240);
    });
  } finally {
    vi.useRealTimers();
  }
};

/** A pointer's press on choice `words`, past the 240 ms hold. */
const picks = async (words: string) => {
  const at = choices().find((each) => each.words === words)?.choice;
  await withChoiceHold(() => {
    at?.dispatchEvent(new MouseEvent("click", { bubbles: true, detail: 1 }));
  });
  await settled();
};

/** Pretends the page runs on a touch screen. */
const onTouchScreen = () => {
  vi.spyOn(window, "matchMedia").mockImplementation((query) =>
    Object.assign(new EventTarget(), {
      matches: query === "(pointer: coarse)",
      media: query,
      onchange: null,
      addListener: vi.fn<() => void>(),
      removeListener: vi.fn<() => void>(),
    })
  );
};

/** Types `value` into the questionnaire's own-words input. */
const typesOther = async (value: string) => {
  const field = [
    ...threadLog().querySelectorAll<HTMLInputElement>(
      'input[aria-label="Other"]'
    ),
  ].find((each) => each.closest("[hidden]") === null);
  if (field === undefined) {
    throw new Error("Missing Other field");
  }
  await act(async () => {
    field.focus();
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(field, value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

/** Whether the thread says that the Soul works. */
const works = () => threadLog().textContent.includes("Thinking");

describe("a chat with a Soul", () => {
  afterEach(leaves);

  it("says it works from the moment it goes on under its own last answer, and no more once its last word is in", async () => {
    const { push } = await talk("goes-on", twoTurns.slice(0, 2));
    const runs = async (
      messages: ChatMessage[],
      partial: ChatUpdate["partial"] = null
    ) => {
      act(() => {
        push({ ...answering([]), partial, messages });
      });
      await settled();
      return works();
    };
    const before = works();

    expect({
      before,
      // Once its person allowed what it asked for: nobody asked anew.
      goesOn: await runs([]),
      lastWord: await runs([message(4, "assistant")]),
      // Allowed as it wrote that: the next turn follows with no pause seen.
      again: await runs([], {
        from: 0,
        text: "",
        code: [],
        tools: [],
        reasoning: { from: 0, text: "" },
      }),
      lastWordAgain: await runs([message(6, "assistant")]),
    }).toStrictEqual({
      before: false,
      goesOn: true,
      lastWord: false,
      again: true,
      lastWordAgain: false,
    });
  });

  it("asks in the Soul's own bubble, the box under it, and sends the choice that is pressed", async () => {
    const { asked } = await talk("asks", askingBack("Sure.", [which]));
    const shown = {
      choices: choices().map(({ words }) => words),
      group: threadLog()
        .querySelector('[data-slot="questionnaire"]')
        ?.getAttribute("aria-label"),
      box: box() !== null,
      send: lastNamed("Send answer"),
    };
    await picks("Harbor");
    const [, answer] = threadLog().querySelectorAll('[data-slot="soul-says"]');

    expect(shown).toStrictEqual({
      choices: ["North", "Harbor"],
      group: "Ada asks",
      box: true,
      send: undefined,
    });
    expect({
      asked,
      choices: choices(),
      says: wordsOf(answer ?? threadLog()).split("Which supplier?").length,
      cursor: document.activeElement === box(),
    }).toStrictEqual({
      asked: ["send asks Harbor"],
      choices: [],
      says: 2,
      cursor: true,
    });
  });

  it("asks several questions one after the other, never says one twice, and takes typed words for an answer", async () => {
    const { asked } = await talk(
      "several",
      askingBack("Which supplier? And one more thing.", [
        which,
        {
          kind: "choice",
          question: "Which site?",
          options: [{ label: "South" }],
        },
      ])
    );
    await picks("North");
    const { activeElement } = document;
    await typed("The cheapest, at the south site");
    await sent();

    expect(activeElement?.textContent).toContain("Which site?");
    expect(asked).toStrictEqual([
      "send several The cheapest, at the south site",
    ]);
    expect(wordsOf(threadLog()).split("Which supplier?")).toHaveLength(2);
    expect(choices()).toStrictEqual([]);
  });

  it("keeps the questions, choices, words and cursor while sending and when sending fails", async () => {
    let inFlight = Promise.withResolvers<boolean>();
    const { asked } = await talk(
      "fails",
      askingBack("Sure.", [
        which,
        {
          kind: "choice",
          question: "Which site?",
          options: [{ label: "South" }],
          multiple: true,
        },
      ]),
      {},
      {
        taking: async () => {
          await inFlight.promise;
        },
      }
    );
    await picks("North");
    const south =
      threadLog().querySelector<HTMLButtonElement>('[role="checkbox"]');
    await press(south ?? undefined);
    await typesOther("Dock 4");
    const submit = [...threadLog().querySelectorAll("button")].find(
      (each) => wordsOf(each) === "Send answer"
    );
    // Start sending without resolving core yet.
    await act(async () => {
      submit?.click();
      await Promise.resolve();
    });
    const questionnaire = threadLog().querySelector(
      '[data-slot="questionnaire"]'
    );
    // While sending, choices stay enabled (read-only) and presses change nothing.
    await act(async () => {
      south?.click();
      south?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "1", bubbles: true })
      );
      await Promise.resolve();
    });
    const whileSending = {
      stillShown: wordsOf(threadLog()).includes("Which site?"),
      busy: questionnaire?.getAttribute("aria-busy"),
      checkboxDisabled: south?.disabled,
      checkboxChecked: south?.getAttribute("aria-checked"),
      submitDisabled: submit?.getAttribute("aria-disabled"),
      submitBusy: submit?.getAttribute("aria-busy"),
      inBox: document.activeElement === box(),
    };
    // Core refuses the send: the question, choice, words and focus stay, with the error.
    await act(async () => {
      inFlight.reject(internalErrors.create("internal.unexpected"));
      await Promise.resolve();
    });
    await settled();
    const visibleOther = [
      ...threadLog().querySelectorAll<HTMLInputElement>(
        'input[aria-label="Other"]'
      ),
    ].find((each) => each.closest("[hidden]") === null);
    const afterFailure = {
      stillShown: wordsOf(threadLog()).includes("Which site?"),
      checked: south?.getAttribute("aria-checked"),
      other: visibleOther?.value,
      error: threadLog().querySelector('[role="alert"]')?.textContent,
      inBox: document.activeElement === box(),
    };
    // Sending again once core takes it moves the cursor to the box.
    inFlight = Promise.withResolvers<boolean>();
    inFlight.resolve(true);
    await press(submit);

    expect({
      whileSending,
      afterFailure,
      asked,
      choicesAfter: choices(),
      inBoxAfter: document.activeElement === box(),
    }).toStrictEqual({
      whileSending: {
        stillShown: true,
        busy: "true",
        checkboxDisabled: false,
        checkboxChecked: "true",
        submitDisabled: "true",
        submitBusy: "true",
        inBox: false,
      },
      afterFailure: {
        stillShown: true,
        checked: "true",
        other: "Dock 4",
        error: "Could not send the answer",
        inBox: false,
      },
      asked: [
        "send fails 1. Which supplier? — North\n2. Which site? — South and Dock 4",
        "send fails 1. Which supplier? — North\n2. Which site? — South and Dock 4",
      ],
      choicesAfter: [],
      inBoxAfter: true,
    });
  });

  it("keeps a single choice enabled and read-only while sending, and retries with Enter after a failure", async () => {
    let inFlight = Promise.withResolvers<boolean>();
    const { asked } = await talk(
      "single-fails",
      askingBack("Sure.", [which]),
      {},
      {
        taking: async () => {
          await inFlight.promise;
        },
      }
    );
    const radios = [
      ...threadLog().querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    ];
    const [northRadio, harborRadio] = radios;
    harborRadio?.focus();
    await picks("Harbor");
    const disabledWhileSending = radios.map((radio) => radio.disabled);
    // Another press by mouse, key or Space changes nothing while sending.
    await picks("North");
    await withChoiceHold(() => {
      harborRadio?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "1", bubbles: true })
      );
      northRadio?.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true })
      );
    });
    const whileSending = {
      disabled: disabledWhileSending,
      checked: radios.map((radio) => radio.getAttribute("aria-checked")),
      onRadio: document.activeElement === harborRadio,
      asked: [...asked],
    };
    // Core refuses: focus stays on the choice, and Enter sends it again.
    await act(async () => {
      inFlight.reject(internalErrors.create("internal.unexpected"));
      await Promise.resolve();
    });
    await settled();
    const afterFailure = {
      disabled: radios.map((radio) => radio.disabled),
      onRadio: document.activeElement === harborRadio,
      checked: harborRadio?.getAttribute("aria-checked"),
      error: threadLog().querySelector('[role="alert"]')?.textContent,
    };
    inFlight = Promise.withResolvers<boolean>();
    inFlight.resolve(true);
    await act(async () => {
      harborRadio?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
      await Promise.resolve();
    });
    await settled();

    expect({
      whileSending,
      afterFailure,
      asked,
      choicesAfter: choices(),
      inBoxAfter: document.activeElement === box(),
    }).toStrictEqual({
      whileSending: {
        disabled: [false, false],
        checked: ["false", "true"],
        onRadio: true,
        asked: ["send single-fails Harbor"],
      },
      afterFailure: {
        disabled: [false, false],
        onRadio: true,
        checked: "true",
        error: "Could not send the answer",
      },
      asked: ["send single-fails Harbor", "send single-fails Harbor"],
      choicesAfter: [],
      inBoxAfter: true,
    });
  });

  it("prevents answering the questions twice while a typed message is on its way", async () => {
    const inFlight = Promise.withResolvers<boolean>();
    const { asked } = await talk(
      "typed-in-flight",
      askingBack("Sure.", [which]),
      {},
      {
        taking: async () => {
          await inFlight.promise;
        },
      }
    );
    await typed("Either works");
    await act(async () => {
      box()?.closest("form")?.requestSubmit();
      await Promise.resolve();
    });
    const radios = [
      ...threadLog().querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    ];
    const disabledWhileSending = radios.map((radio) => radio.disabled);
    await picks("Harbor");
    const askedWhileSending = [...asked];
    await act(async () => {
      inFlight.resolve(true);
      await Promise.resolve();
    });
    await settled();

    expect({
      disabledWhileSending,
      askedWhileSending,
      askedAfter: asked,
      choicesAfter: choices(),
    }).toStrictEqual({
      disabledWhileSending: [true, true],
      askedWhileSending: ["send typed-in-flight Either works"],
      askedAfter: ["send typed-in-flight Either works"],
      choicesAfter: [],
    });
  });

  it("holds single-choice questions off while there is no model, by mouse, touch and keys", async () => {
    const { asked } = await talk(
      "no-model",
      askingBack("Sure.", [which]),
      {},
      { models: [] }
    );
    const fieldset = threadLog().querySelector<HTMLElement>(
      '[data-slot="questionnaire-item"]'
    );
    const radios = [
      ...threadLog().querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    ];
    // Mouse click.
    await picks("Harbor");
    // Touch screen tap.
    onTouchScreen();
    await picks("North");
    // Disabled radios cannot take focus; keys 1, Space and Enter send nothing.
    radios[0]?.focus();
    const radioFocused = document.activeElement === radios[0];
    await withChoiceHold(() => {
      fieldset?.focus();
      fieldset?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "1", bubbles: true })
      );
      radios[0]?.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true })
      );
      fieldset?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
    });
    await settled();

    expect({
      disabled: radios.map((radio) => radio.disabled),
      radioFocused,
      checked: radios.map((radio) => radio.getAttribute("aria-checked")),
      asked,
      alert: threadLog().querySelector('[role="alert"]')?.textContent ?? null,
    }).toStrictEqual({
      disabled: [true, true],
      radioFocused: false,
      checked: ["false", "false"],
      asked: [],
      alert: null,
    });
  });

  it("answers a single-choice question with keys 1, Space and Enter", async () => {
    // Key 1 picks the first choice and sends after the 240 ms hold.
    const one = await talk("key-1", askingBack("Sure.", [which]));
    const firstRadio =
      threadLog().querySelector<HTMLButtonElement>('[role="radio"]');
    await withChoiceHold(() => {
      firstRadio?.focus();
      firstRadio?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "1", bubbles: true })
      );
    });
    await settled();
    const sentOne = [...one.asked];
    await leaves();

    // Space on a focused radio chooses and sends after the 240 ms hold.
    const space = await talk("key-space", askingBack("Sure.", [which]));
    const [, harborRadio] =
      threadLog().querySelectorAll<HTMLButtonElement>('[role="radio"]');
    await withChoiceHold(() => {
      harborRadio?.focus();
      harborRadio?.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true })
      );
      harborRadio?.click();
    });
    await settled();
    const sentSpace = [...space.asked];
    await leaves();

    // Enter sends the chosen radio at once.
    const enter = await talk("key-enter", askingBack("Sure.", [which]));
    const [northRadio] =
      threadLog().querySelectorAll<HTMLButtonElement>('[role="radio"]');
    await act(async () => {
      northRadio?.focus();
      northRadio?.click();
      await Promise.resolve();
    });
    await act(async () => {
      northRadio?.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
      await Promise.resolve();
    });
    await settled();

    expect({
      sentOne,
      sentSpace,
      sentEnter: enter.asked,
    }).toStrictEqual({
      sentOne: ["send key-1 North"],
      sentSpace: ["send key-space Harbor"],
      sentEnter: ["send key-enter North"],
    });
  });

  it("leaves the cursor on the Soul's bubble instead of the box on a touch screen, and only once core took the answer", async () => {
    onTouchScreen();
    let inFlight = Promise.withResolvers<boolean>();
    const { asked } = await talk(
      "touch-asks",
      askingBack("Sure.", [which]),
      {},
      {
        taking: async () => {
          await inFlight.promise;
        },
      }
    );
    const [answer] = threadLog().querySelectorAll('[data-slot="soul-says"]');
    const radios = [
      ...threadLog().querySelectorAll<HTMLButtonElement>('[role="radio"]'),
    ];
    const [, harborRadio] = radios;
    harborRadio?.focus();
    await picks("Harbor");
    const disabledWhileSending = radios.map((radio) => radio.disabled);
    await act(async () => {
      inFlight.reject(internalErrors.create("internal.unexpected"));
      await Promise.resolve();
    });
    await settled();
    const afterFailure = {
      disabledWhileSending,
      disabled: radios.map((radio) => radio.disabled),
      onRadio: document.activeElement === harborRadio,
      onSays: document.activeElement === answer,
      inBox: document.activeElement === box(),
      error: threadLog().querySelector('[role="alert"]')?.textContent,
    };
    inFlight = Promise.withResolvers<boolean>();
    inFlight.resolve(true);
    await picks("Harbor");

    expect({
      afterFailure,
      asked,
      onSaysAfter: document.activeElement === answer,
      inBoxAfter: document.activeElement === box(),
      choicesAfter: choices(),
    }).toStrictEqual({
      afterFailure: {
        disabledWhileSending: [false, false],
        disabled: [false, false],
        onRadio: true,
        onSays: false,
        inBox: false,
        error: "Could not send the answer",
      },
      asked: ["send touch-asks Harbor", "send touch-asks Harbor"],
      onSaysAfter: true,
      inBoxAfter: false,
      choicesAfter: [],
    });
  });

  it("keeps focus where the person moved it while sending, and puts it on the Soul's words when another tab answers", async () => {
    // Desktop: moving focus outside the Soul's bubble while sending keeps it there.
    let inFlight = Promise.withResolvers<boolean>();
    await talk(
      "moved-desktop",
      askingBack("Sure.", [which]),
      {},
      {
        taking: async () => {
          await inFlight.promise;
        },
      }
    );
    await picks("Harbor");
    const more = lastNamed("More");
    more?.focus();
    await act(async () => {
      inFlight.resolve(true);
      await Promise.resolve();
    });
    await settled();
    const desktopKept = document.activeElement === more;
    await leaves();

    // Touch screen: moving focus to the box while sending keeps it in the box.
    onTouchScreen();
    inFlight = Promise.withResolvers<boolean>();
    await talk(
      "moved-touch",
      askingBack("Sure.", [which]),
      {},
      {
        taking: async () => {
          await inFlight.promise;
        },
      }
    );
    await picks("Harbor");
    box()?.focus();
    await act(async () => {
      inFlight.resolve(true);
      await Promise.resolve();
    });
    await settled();
    const touchKept = document.activeElement === box();
    await leaves();

    // Another tab answers while focus is on a choice: focus lands on the Soul's words.
    const initial = askingBack("Sure.", [which]);
    const { push } = await talk("other-tab", initial);
    const [answer] = threadLog().querySelectorAll('[data-slot="soul-says"]');
    const [, harborRadio] =
      threadLog().querySelectorAll<HTMLButtonElement>('[role="radio"]');
    harborRadio?.focus();
    await act(async () => {
      push({
        ...answering([]),
        partial: null,
        running: false,
        binding: withAda,
        waits: { at: 2, waiting: [], more: {}, refused: [] },
        messages: [
          ...initial,
          {
            id: 3,
            role: "user",
            text: "North",
            at: "2026-11-01T08:02:00.000Z",
          },
        ],
      });
      await Promise.resolve();
    });
    await settled();

    expect({
      desktopKept,
      touchKept,
      otherTabChoices: choices(),
      otherTabOnSays: document.activeElement === answer,
      otherTabInBox: document.activeElement === box(),
    }).toStrictEqual({
      desktopKept: true,
      touchKept: true,
      otherTabChoices: [],
      otherTabOnSays: true,
      otherTabInBox: false,
    });
  });

  it("keeps a Soul's questions in its bubble and keeps choices made while the Soul is read, or when it can't be read", async () => {
    const loading = Promise.withResolvers<Soul>();
    await talk(
      "late-soul",
      askingBack("Sure.", [
        which,
        {
          kind: "choice",
          question: "Which site?",
          options: [{ label: "South" }],
          multiple: true,
        },
      ]),
      {},
      { soul: async () => await loading.promise }
    );
    const beforeLoaded = {
      choices: choices().map(({ words }) => words),
      workSummary: wordsOf(threadLog()).includes("Worked"),
    };
    await picks("North");
    const south = threadLog().querySelector<HTMLElement>('[role="checkbox"]');
    await press(south ?? undefined);
    const formBefore = threadLog().querySelector('[data-slot="questionnaire"]');
    await act(async () => {
      loading.resolve(ada);
      await Promise.resolve();
    });
    await settled();
    const afterLoaded = {
      sameForm:
        threadLog().querySelector('[data-slot="questionnaire"]') === formBefore,
      stillInBubble: formBefore?.closest('[data-slot="bubble"]') !== null,
      checked: south?.getAttribute("aria-checked"),
      group: formBefore?.getAttribute("aria-label"),
    };
    await leaves();

    const unreadable = await talk(
      "unreadable-soul",
      askingBack("Sure.", [which]),
      {},
      {
        soul: async () => {
          await Promise.resolve();
          throw teammateErrors.create("teammate.not_found");
        },
      }
    );
    const whenUnreadable = {
      choices: choices().map(({ words }) => words),
      workSummary: wordsOf(threadLog()).includes("Worked"),
    };
    await picks("Harbor");

    expect({
      beforeLoaded,
      afterLoaded,
      whenUnreadable,
      sentUnreadable: unreadable.asked,
    }).toStrictEqual({
      beforeLoaded: {
        choices: ["North", "Harbor"],
        workSummary: false,
      },
      afterLoaded: {
        sameForm: true,
        stillInBubble: true,
        checked: "true",
        group: "Ada asks",
      },
      whenUnreadable: {
        choices: ["North", "Harbor"],
        workSummary: false,
      },
      sentUnreadable: ["send unreadable-soul Harbor"],
    });
  });

  it("hides a single structured question's title from sight when the Soul's words already ask it", async () => {
    const hiddenClass = stylex.props(visuallyHidden).className;
    await talk(
      "structured-told",
      askingBack("How many seats do you need?", [
        { kind: "number", id: "seats", label: "How many seats do you need?" },
      ])
    );
    const toldTitle = threadLog().querySelector(
      '[data-slot="questionnaire-title"]'
    );
    const toldFieldset = threadLog().querySelector(
      '[data-slot="questionnaire-item"]'
    );
    const told = {
      hidden: toldTitle?.parentElement?.className === hiddenClass,
      labelled: toldFieldset?.getAttribute("aria-labelledby") === toldTitle?.id,
    };
    await leaves();

    await talk(
      "structured-untold",
      askingBack("Sure.", [
        { kind: "number", id: "seats", label: "How many seats do you need?" },
      ])
    );
    const untoldTitle = threadLog().querySelector(
      '[data-slot="questionnaire-title"]'
    );

    expect({
      hiddenClassDefined: hiddenClass !== "",
      told,
      untoldHidden: untoldTitle?.parentElement?.className === hiddenClass,
    }).toStrictEqual({
      hiddenClassDefined: true,
      told: { hidden: true, labelled: true },
      untoldHidden: false,
    });
  });

  it("leaves a question for the person's own words to the box", async () => {
    await talk(
      "open",
      askingBack("Sure.", [{ kind: "text", id: "ref", label: "Which number?" }])
    );
    expect(wordsOf(threadLog())).toContain("Which number?");
    expect(threadLog().querySelector("input, textarea")).toBeNull();
    expect(box()).not.toBeNull();
  });

  it("has the actions of each message beside it, Ask again only on the last answer", async () => {
    const { asked } = await talk("beside", twoTurns);
    const shown = beside();
    await press(lastNamed("More"));
    const onLast = menu().map(({ words }) => words);
    await chooses("Ask again");
    const again = {
      asked: [...asked],
      focused: document.activeElement === box(),
    };
    await press(
      [...threadLog().querySelectorAll("button")].filter(
        (each) => each.getAttribute("aria-label") === "More"
      )[1]
    );

    expect({
      shown,
      onLast,
      again,
      onFirst: menu().map(({ words }) => words),
    }).toStrictEqual({
      shown: [
        ["Reply", "More"],
        ["React", "Reply", "More"],
        ["Reply", "More"],
        ["React", "Reply", "More"],
      ],
      onLast: ["Copy", "Ask again"],
      again: { asked: ["askAgain beside openai/gpt-5"], focused: true },
      onFirst: ["Copy"],
    });
  });

  it("lets nothing be done with an answer still written", async () => {
    await talk("written", twoTurns.slice(0, 3), {
      partial: {
        from: 0,
        text: "It leaves",
        code: [],
        tools: [],
        reasoning: { from: 0, text: "" },
      },
      running: true,
    });
    expect(lastNamed("More")?.closest("[inert]")).not.toBeNull();
    expect(threadLog().textContent).toContain("It");
  });

  it("answers a message with its first lines over the question, typed on in the box", async () => {
    const text =
      "I **compared** them.\n\n- North is late\n- [Harbor](https://harbor.example) is not\n- Delta is\n\nShall I write?";
    const { questions } = await talk("reply", [
      message(1, "user"),
      { ...message(2, "assistant"), text },
    ]);
    await press(lastNamed("Reply"));
    const focused = document.activeElement === box();
    await typed("Yes please");
    await sent();

    expect({
      focused,
      asked: questions.map((each) => each.text),
    }).toStrictEqual({
      focused: true,
      asked: [
        "> I compared them.\n> North is late\n> Harbor is not…\n\nYes please",
      ],
    });
  });

  it("copies a message, the person's as they typed it, says so, and leaves the focus where it was", async () => {
    const writeText = vi
      .spyOn(navigator.clipboard, "writeText")
      .mockResolvedValue();
    await talk("copy", [
      { ...message(1, "user"), text: "2 * 3 * 4?" },
      { ...message(2, "assistant"), text: "**24**" },
    ]);
    await press(lastNamed("More"));
    await chooses("Copy");
    expect(document.activeElement).toBe(lastNamed("More"));
    await press(buttonLabelled("More"));
    writeText.mockRejectedValueOnce(new Error("refused"));
    await chooses("Copy");
    expect(writeText.mock.calls).toStrictEqual([["**24**"], ["2 * 3 * 4?"]]);
    expect(document.body.textContent).toContain("Copied");
    expect(document.body.textContent).toContain("Copying didn't work");
  });

  it("opens the same from a hold on the message where a finger presses", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation((query) =>
      Object.assign(new EventTarget(), {
        matches: query === "(pointer: coarse)",
        media: query,
        onchange: null,
        addListener: vi.fn<() => void>(),
        removeListener: vi.fn<() => void>(),
      })
    );
    await talk("hold", twoTurns);
    await act(async () => {
      [...threadLog().querySelectorAll("p")]
        .at(-1)
        ?.dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true })
        );
      await Promise.resolve();
    });
    await settled();
    const held = menu().map(({ words }) => words);
    await chooses("React");

    expect({
      held,
      reacts: buttonLabelled("Like") !== undefined,
    }).toStrictEqual({
      held: ["React", "Reply", "Copy", "Ask again"],
      reacts: true,
    });
  });

  it("shows the web pages of an answer, and none under one that failed", async () => {
    const { at } = message(1, "user");
    const pagesUnder = async (id: string, failed: boolean) => {
      await talk(id, [
        message(1, "user"),
        {
          id: 2,
          role: "assistant",
          text: "",
          code: [],
          tools: [
            { callId: "search", tool: "webSearch", input: {}, codeBefore: 0 },
          ],
          calls: true,
          end: "done",
          at,
        },
        {
          id: 3,
          role: "result",
          callId: "search",
          text: "Found",
          failed: false,
          webSources: [
            { title: "Dry", url: "https://dry.example/", host: "dry.example" },
          ],
          at,
        },
        {
          id: 4,
          role: "assistant",
          text: "Dry on",
          code: [],
          tools: [],
          ...(failed
            ? { end: "failed", failure: "model.rate_limited" }
            : { end: "done" }),
          at,
        },
      ]);
      const said = wordsOf(threadLog());
      await leaves();
      return said.includes("Source (1)");
    };
    const under = await pagesUnder("found", false);
    const underFailed = await pagesUnder("fell", true);
    expect({ under, underFailed }).toStrictEqual({
      under: true,
      underFailed: false,
    });
  });

  it("says when each group of messages began: after a while, and on another day", async () => {
    const times = [
      "2026-11-01T10:00:00",
      "2026-11-01T10:14:00",
      "2026-11-01T10:29:00",
      "2026-11-01T23:59:00",
      "2026-11-02T00:01:00",
      "2026-11-02T00:02:00",
    ].map((time) => new Date(time).toISOString());
    vi.useFakeTimers({
      toFake: ["Date"],
      now: new Date("2026-11-02T09:00:00"),
    });
    await talk(
      "times",
      times.map((time, index) => ({
        ...message(index + 1, index % 2 === 0 ? "user" : "assistant"),
        at: time,
      }))
    );
    const shown = [...threadLog().querySelectorAll("time")];
    expect(shown.map(({ dateTime }) => dateTime)).toStrictEqual([
      times[0],
      times[2],
      times[3],
      times[4],
    ]);
    expect(wordsOf(shown.at(-1) ?? document.body)).toBe("Today 12:01 AM");
  });

  it("keeps the model picker hidden in a healthy Soul chat, but offers it in an empty box after a cut-off answer that thought", async () => {
    const efforts: Record<string, ModelEfforts> = {
      "openai/gpt-5": { levels: ["low", "medium", "high"], default: "high" },
    };

    // Healthy Soul chat: hidden at rest and while typing.
    await talk("soul-healthy", twoTurns.slice(0, 2), {}, { efforts });
    const healthyEmpty = modelButton()?.getAttribute("aria-label") ?? null;
    await act(async () => {
      const editor = box();
      if (editor !== null) {
        typeInPrompt(editor, "Drafting");
      }
      await Promise.resolve();
    });
    const healthyTyped = modelButton()?.getAttribute("aria-label") ?? null;
    await leaves();

    // Cut-off Soul answer without thinking: no thinking hint, picker stays hidden.
    await talk(
      "soul-plain-cutoff",
      [
        message(1, "user"),
        {
          id: 2,
          role: "assistant",
          text: "Half",
          code: [],
          tools: [],
          end: "cut_off",
          at: "2026-11-01T08:01:00.000Z",
        },
      ],
      { cutOff: true },
      { efforts }
    );
    const plainCutOffWords = wordsOf(threadLog());
    const plainCutOffPicker = modelButton()?.getAttribute("aria-label") ?? null;
    await leaves();

    // Cut-off Soul answer that thought: shows the lower-thinking hint and keeps
    // the picker available in the empty box so thinking can be lowered before Continue.
    const cutOff = await talk(
      "soul-thought-cutoff",
      [
        message(1, "user"),
        {
          id: 2,
          role: "assistant",
          text: "Half",
          code: [],
          tools: [],
          end: "cut_off",
          reasoning: { text: "Thought hard.", ms: 6000 },
          at: "2026-11-01T08:01:00.000Z",
        },
      ],
      { cutOff: true },
      { efforts }
    );
    const thoughtCutOffWords = wordsOf(threadLog());
    const thoughtCutOffPicker =
      modelButton()?.getAttribute("aria-label") ?? null;
    await act(async () => {
      modelButton()?.click();
      await Promise.resolve();
    });
    const gpt5 = [
      ...document.querySelectorAll('[data-slot="dropdown-menu-sub-trigger"]'),
    ].find((each) => each.textContent?.startsWith("GPT-5"));
    await act(async () => {
      if (gpt5 instanceof HTMLElement) {
        gpt5.click();
      }
      await Promise.resolve();
    });
    const low = [...document.querySelectorAll('[role="menuitemradio"]')].find(
      (each) => each.textContent?.startsWith("Low")
    );
    await act(async () => {
      if (low instanceof HTMLElement) {
        low.click();
      }
      await Promise.resolve();
    });
    act(() => {
      buttonNamed("Continue")?.click();
    });
    await settled();

    // Once the follow-up finishes cleanly, the Soul chat hides the picker again.
    act(() => {
      cutOff.push({
        ...answering([]),
        partial: null,
        running: false,
        binding: withAda,
        waits: { at: 1, waiting: [], more: {}, refused: [] },
        messages: [message(3, "assistant")],
        cutOff: false,
      });
    });
    await settled();
    const afterRecovered = modelButton()?.getAttribute("aria-label") ?? null;

    expect({
      healthyEmpty,
      healthyTyped,
      plainCutOffHint: plainCutOffWords.includes("lower thinking"),
      plainCutOffPicker,
      thoughtCutOffHint: thoughtCutOffWords.includes("lower thinking"),
      thoughtCutOffPicker,
      asked: cutOff.asked,
      afterRecovered,
    }).toStrictEqual({
      healthyEmpty: null,
      healthyTyped: null,
      plainCutOffHint: false,
      plainCutOffPicker: null,
      thoughtCutOffHint: true,
      thoughtCutOffPicker:
        "Model: GPT-5, thinking high. Change model or thinking",
      asked: ["continueTurn soul-thought-cutoff openai/gpt-5 low"],
      afterRecovered: null,
    });
  });
});
