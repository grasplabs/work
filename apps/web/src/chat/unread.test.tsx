// @vitest-environment happy-dom
import type { ChatMessage } from "@grasp-os/shared/chat";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type { AnyRouter } from "@tanstack/react-router";
import { act, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { useFrameRead } from "../frame/frame-read.ts";
import { useMarkRead } from "./unread.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const question = (id: number): ChatMessage => ({
  id,
  role: "user",
  text: `Question ${id}`,
  at: "2026-11-25T09:00:00.000Z",
});

const answer = (id: number): ChatMessage => ({
  id,
  role: "assistant",
  text: `Answer ${id}`,
  code: [],
  tools: [],
  end: "done",
  at: "2026-11-25T09:01:00.000Z",
});

const asking = (id: number, callId: string): ChatMessage => ({
  id,
  role: "assistant",
  text: "",
  code: [],
  tools: [],
  asked: {
    callId,
    questions: [{ kind: "boolean", id: "vat", label: "With VAT?" }],
  },
  end: "done",
  at: "2026-11-25T09:01:00.000Z",
});

const askResult = (
  id: number,
  callId: string,
  failed = false
): ChatMessage => ({
  id,
  role: "result",
  callId,
  text: failed ? "askQuestions refused" : "Asked.",
  failed,
  at: "2026-11-25T09:01:01.000Z",
});

interface View {
  seenUpTo: number | null;
  stale?: boolean;
  resuming?: boolean;
  messages: ChatMessage[];
  running: boolean;
  loaded: boolean;
  waits?: Parameters<typeof useMarkRead>[1]["waits"];
}

/** Whether the tab is shown, as the page reads it. */
const showTab = (shown: boolean) => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (shown ? "visible" : "hidden"),
  });
  document.dispatchEvent(new Event("visibilitychange"));
};

/** The chat's view as the page shows it now, whether it is in front of the person, and who reads it. */
const shownChat: {
  state: { chatId: string; view: View; seen: boolean };
  listeners: Set<() => void>;
} = {
  state: {
    chatId: "chat-1",
    view: { messages: [], running: false, loaded: false, seenUpTo: null },
    seen: true,
  },
  listeners: new Set(),
};

const subscribe = (listener: () => void) => {
  shownChat.listeners.add(listener);
  return () => {
    shownChat.listeners.delete(listener);
  };
};

/** What Home counts, as the frame beside the chat reads it. */
const homeCount = {
  name: "home-count",
  read: vi.fn<() => Promise<number>>().mockResolvedValue(1),
};

/** Chat open with what the page shows of it. */
const Page = () => {
  useFrameRead(homeCount);
  const { chatId, view, seen } = useSyncExternalStore(
    subscribe,
    () => shownChat.state
  );
  useMarkRead(chatId, view, seen);
  return null;
};

const opened = async (view: View, seen = true, seenBefore = 0) => {
  shownChat.state = { chatId: "chat-1", view, seen };
  homeCount.read.mockClear();
  const markRead = vi
    .fn<(chatId: string, upTo?: number) => Promise<number | null>>()
    .mockResolvedValue(seenBefore);
  const session = { chats: { markRead } };
  const core = {
    withSession: async <T,>(
      action: (reached: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const router: AnyRouter = createRouter({
    routeTree: createRootRoute({ component: Page }),
    history: createMemoryHistory(),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(<RouterProvider router={router} />);
    await router.load();
  });
  return {
    markRead,
    show: async (
      next: Partial<{ chatId: string; view: View; seen: boolean }>
    ) => {
      shownChat.state = { ...shownChat.state, ...next };
      await act(async () => {
        for (const listener of shownChat.listeners) {
          listener();
        }
        await Promise.resolve();
      });
    },
  };
};

describe("where the person has read a chat to", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    showTab(true);
  });

  const view = {
    seenUpTo: 0,
    messages: [question(1), answer(2)],
    running: false,
    loaded: true,
  };
  const writing = {
    ...view,
    messages: [...view.messages, question(3)],
    running: true,
  };
  const answered = { ...view, messages: [...writing.messages, answer(4)] };

  it("clears the sidebar dot on open and when the next answer ends", async () => {
    const chat = await opened(view);
    expect(chat.markRead.mock.calls).toStrictEqual([["chat-1", 2]]);
    await chat.show({ view: writing });
    await chat.show({ view: { ...answered, running: true } });
    expect(chat.markRead).toHaveBeenCalledOnce();
    await chat.show({ view: answered });
    await chat.show({ view: { ...answered } });
    expect(chat.markRead.mock.calls).toStrictEqual([
      ["chat-1", 2],
      ["chat-1", 4],
    ]);
  });

  it("has Home counted again once an unread answer is opened, not at each answer after it", async () => {
    const chat = await opened(view);
    expect(homeCount.read).toHaveBeenCalledTimes(2);
    await chat.show({ view: writing });
    await chat.show({ view: answered });
    expect(chat.markRead).toHaveBeenCalledTimes(2);
    expect(homeCount.read).toHaveBeenCalledTimes(2);
  });

  it("has Home counted again once a question the person had seen is answered", async () => {
    const asks = {
      ...view,
      messages: [question(1), asking(2, "call-1"), askResult(3, "call-1")],
    };
    const chat = await opened(asks, true, 3);
    const counts = { opened: homeCount.read.mock.calls.length };
    const messages = [...asks.messages, question(4)];
    await chat.show({ view: { ...asks, messages, running: true } });
    // Another question in the reply: counted once for answering the first, never in a loop.
    const asksAgain = [
      ...messages,
      asking(5, "call-2"),
      askResult(6, "call-2"),
    ];
    await chat.show({ view: { ...asks, messages: asksAgain } });
    await chat.show({ view: { ...asks, messages: asksAgain } });
    const afterFirst = homeCount.read.mock.calls.length;
    // Answering the second question, even if the turn stops short of a reply, counts once more.
    const stopped = [...asksAgain, question(7)];
    await chat.show({ view: { ...asks, messages: stopped, running: true } });
    await chat.show({ view: { ...asks, messages: stopped } });
    const afterStopped = homeCount.read.mock.calls.length;
    // Normal replies after that cause no extra Home read.
    const later = [...stopped, question(8)];
    await chat.show({ view: { ...asks, messages: later, running: true } });
    await chat.show({ view: { ...asks, messages: [...later, answer(9)] } });
    const afterNormal = homeCount.read.mock.calls.length;
    // A refused askQuestions call does not count as an open question.
    const refused = [
      ...later,
      answer(9),
      asking(10, "call-3"),
      askResult(11, "call-3", true),
    ];
    await chat.show({ view: { ...asks, messages: refused } });
    const afterRefused = [...refused, question(12)];
    await chat.show({
      view: { ...asks, messages: afterRefused, running: true },
    });
    await chat.show({
      view: { ...asks, messages: [...afterRefused, answer(13)] },
    });
    expect({
      ...counts,
      afterFirst,
      afterStopped,
      afterNormal,
      afterRefused: homeCount.read.mock.calls.length,
      marked: chat.markRead.mock.calls.length,
    }).toStrictEqual({
      opened: 1,
      afterFirst: 2,
      afterStopped: 3,
      afterNormal: 3,
      afterRefused: 3,
      marked: 6,
    });
  });

  it("has Home counted again once a waiting web search or routine question is decided", async () => {
    const waiting = {
      ...view,
      waits: {
        at: 1_764_061_260_000,
        waiting: [
          {
            kind: "webSearch" as const,
            item: {
              id: "search-1",
              callId: "call-1",
              queries: ["VAT rate"],
            },
          },
        ],
        more: {},
        refused: [],
      },
    };
    const chat = await opened(waiting, true, 2);
    expect(homeCount.read).toHaveBeenCalledOnce();
    const clear = { ...view, waits: { ...waiting.waits, waiting: [] } };
    await chat.show({ view: { ...clear, running: true } });
    await chat.show({
      view: { ...clear, messages: [...view.messages, answer(3)] },
    });
    expect(chat.markRead).toHaveBeenCalledTimes(2);
    expect(homeCount.read).toHaveBeenCalledTimes(2);
  });

  it("does not treat switching from an asking chat to another cached chat as an answer", async () => {
    const chat = await opened(
      {
        ...view,
        messages: [question(1), asking(2, "call-1"), askResult(3, "call-1")],
      },
      true,
      3
    );
    expect(homeCount.read).toHaveBeenCalledOnce();
    // Switching directly to an already-read cached chat causes no extra Home read.
    chat.markRead.mockResolvedValueOnce(2);
    await chat.show({ chatId: "chat-2", view });
    expect(homeCount.read).toHaveBeenCalledOnce();
    // Switching directly to an unread cached chat counts as a new opening.
    chat.markRead.mockResolvedValueOnce(0);
    await chat.show({ chatId: "chat-3", view });
    expect(homeCount.read).toHaveBeenCalledTimes(2);
  });

  it("leaves Home's count as it is on opening a chat that was read", async () => {
    const chat = await opened(view, true, 2);
    expect(chat.markRead).toHaveBeenCalledOnce();
    expect(homeCount.read).toHaveBeenCalledOnce();
  });

  it("reads only through the question on opening while its answer is being written", async () => {
    const chat = await opened(writing);
    await chat.show({ view: answered });
    expect(chat.markRead.mock.calls).toStrictEqual([
      ["chat-1", 3],
      ["chat-1", 4],
    ]);
  });

  it("reads a reply already stored on opening again when its turn ends", async () => {
    const chat = await opened({ ...view, running: true });
    await chat.show({ view });
    expect(chat.markRead.mock.calls).toStrictEqual([
      ["chat-1", 2],
      ["chat-1", 2],
    ]);
  });

  it("reads again as a turn ends that stopped short of an answer, once for each", async () => {
    const asked = { ...view, messages: [question(1)] };
    const chat = await opened(asked);
    await chat.show({ view: { ...asked, running: true } });
    await chat.show({ view: asked });
    await chat.show({ view: { ...asked } });
    // Continued, and stopped again after what it had said before.
    await chat.show({ view: { ...view, running: true } });
    await chat.show({ view });
    await chat.show({ view: { ...view, running: true } });
    await chat.show({ view });
    // A turn that stopped at once, before the page ever saw it run.
    await chat.show({ view: { ...writing, running: false } });
    await chat.show({ view: { ...writing, running: false } });
    expect(chat.markRead.mock.calls).toStrictEqual([
      ["chat-1", 1],
      ["chat-1", 1],
      ["chat-1", 2],
      ["chat-1", 2],
      ["chat-1", 3],
    ]);
  });

  it("waits for the watch to catch up on opening and after a dropped connection", async () => {
    const chat = await opened({ ...view, loaded: false, messages: [] });
    await chat.show({ view: { ...view, stale: true } });
    expect(chat.markRead).not.toHaveBeenCalled();
    await chat.show({ view });
    await chat.show({ view: { ...answered, resuming: true } });
    expect(chat.markRead.mock.calls).toStrictEqual([["chat-1", 2]]);
    await chat.show({ view: answered });
    expect(chat.markRead.mock.calls).toStrictEqual([
      ["chat-1", 2],
      ["chat-1", 4],
    ]);
  });

  it("marks an answer that ended in a hidden tab read only when the person returns", async () => {
    showTab(false);
    const chat = await opened(view);
    expect(chat.markRead).not.toHaveBeenCalled();
    act(() => {
      showTab(true);
    });
    await chat.show({ view: writing });
    act(() => {
      showTab(false);
    });
    await chat.show({ view: answered });
    expect(chat.markRead.mock.calls).toStrictEqual([["chat-1", 2]]);
    act(() => {
      showTab(true);
    });
    expect(chat.markRead.mock.calls).toStrictEqual([
      ["chat-1", 2],
      ["chat-1", 4],
    ]);
  });

  it("marks the latest message each time the dock opens, including after a failed mark", async () => {
    const chat = await opened(writing, false);
    await chat.show({ view: answered });
    expect(chat.markRead).not.toHaveBeenCalled();
    chat.markRead.mockRejectedValueOnce(new Error("Offline"));
    await chat.show({ seen: true });
    await chat.show({ seen: false });
    await chat.show({ seen: true });
    expect(chat.markRead.mock.calls).toStrictEqual([
      ["chat-1", 4],
      ["chat-1", 4],
    ]);
  });
});
