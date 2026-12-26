// @vitest-environment happy-dom
import { setTimeout as sleep } from "node:timers/promises";

import { agentErrors } from "@grasp-os/shared/agent";
import type { ChatMessage, ChatsApi, ChatUpdate } from "@grasp-os/shared/chat";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useSyncExternalStore } from "react";
import type { ReactNode } from "react";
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

import { CoreTimeoutError, timeoutMs } from "../core.ts";
import { starting, startTried } from "./chat-starts.ts";
import { isLive, readOlder, readWhole, useFollowedChat } from "./chat-watch.ts";
import type { ChatView } from "./follow-chat.ts";
import { useMarkRead } from "./unread.ts";

// The page and the dock follow one watch of a chat in the same tab.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const messages: ChatMessage[] = [
  { id: 1, role: "user", text: "Question 1", at: "2026-11-26T09:00:00.000Z" },
  {
    id: 2,
    role: "assistant",
    text: "Answer 2",
    code: [],
    tools: [],
    end: "done",
    at: "2026-11-26T09:01:00.000Z",
  },
];

/** The chat the views show. */
let shownChat = "chat-1";

const View = () => {
  const { view } = useFollowedChat(shownChat);
  useMarkRead(shownChat, view, true);
  return view.messages.at(-1)?.text ?? null;
};

/** Whether a view of the chat is live, in words. */
const LiveView = () => {
  const chat = useFollowedChat(shownChat);
  return isLive(chat) ? "live" : "not live";
};

/** Why the chat can't be followed, in words. */
const FailureView = () => (
  <p>{useFollowedChat(shownChat).failure ?? "no failure"}</p>
);

/** Which views show the chat now. */
let views: string[] = [];
const listeners = new Set<() => void>();

const useViews = (): string[] =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    () => views
  );

const Page = () => useViews().map((name) => <View key={name} />);

const LivePage = () => useViews().map((name) => <LiveView key={name} />);

/** Shows `next` views of the chat. */
const showViews = async (next: string[]) => {
  views = next;
  await act(async () => {
    for (const listener of listeners) {
      listener();
    }
    await Promise.resolve();
  });
};

/** The views, as `component` draws them, against a core whose chats are `chats`. */
const opened = async (chats: object, component: () => ReactNode = Page) => {
  const core = {
    withSession: async <T,>(
      run: (session: { chats: object }) => Promise<T>
    ): Promise<T> => await run({ chats }),
  };
  const router = createRouter({
    routeTree: createRootRoute({ component }),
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
};

/** What the page says once it did `does`. */
const textAfter = async (does?: () => void): Promise<string> => {
  await act(async () => {
    does?.();
    await Promise.resolve();
  });
  return document.body.textContent;
};

/** Message `id` of a chat: a question when odd, else its answer. */
const message = (id: number): ChatMessage =>
  id % 2 === 1
    ? {
        id,
        role: "user",
        text: `Message ${id}`,
        at: "2026-11-26T09:00:00.000Z",
      }
    : {
        id,
        role: "assistant",
        text: `Message ${id}`,
        code: [],
        tools: [],
        end: "done",
        at: "2026-11-26T09:00:00.000Z",
      };

const pageUpdate = (ids: number[], older?: boolean): ChatUpdate => ({
  messages: ids.map(message),
  partial: null,
  running: false,
  stopped: null,
  cutOff: false,
  checking: false,
  waiting: null,
  worked: [],
  seenUpTo: 4,
  ...(older === undefined ? {} : { older }),
});

describe("a chat shown twice from one watch", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("marks the messages from one watch read as the page and then the dock open", async () => {
    const markRead = vi.fn<ChatsApi["markRead"]>().mockResolvedValue(0);
    const watch = vi.fn<ChatsApi["watch"]>(
      async (_chatId, _after, onUpdate) => {
        onUpdate(pageUpdate([7, 8], true));
        return await Promise.withResolvers<never>().promise;
      }
    );
    views = ["page"];
    await opened({ watch, markRead });
    await vi.waitFor(() => {
      expect(markRead).toHaveBeenCalledWith(shownChat, 8);
    });
    await showViews(["dock"]);
    expect(watch).toHaveBeenCalledOnce();
    expect(markRead.mock.calls).toStrictEqual([
      [shownChat, 8],
      [shownChat, 8],
    ]);
  });

  it("marks an answer read on returning to a chat once its watch has caught up", async () => {
    shownChat = "chat-2";
    let watches = 0;
    const markRead = vi.fn<ChatsApi["markRead"]>().mockResolvedValue(0);
    const chats = {
      watch: async (
        _chatId: string,
        _after: number | null,
        onUpdate: (update: ChatUpdate) => void
      ) => {
        watches += 1;
        // Left while the answer was written; back once it was done.
        onUpdate({
          messages: watches === 1 ? messages.slice(0, 1) : messages,
          partial: null,
          running: watches === 1,
          stopped: null,
          cutOff: false,
          checking: false,
          waiting: null,
          worked: [],
        });
        return await Promise.withResolvers<never>().promise;
      },
      markRead,
    };
    views = ["first"];
    await opened(chats);
    await vi.waitFor(() => {
      expect(markRead).toHaveBeenCalledOnce();
    });
    await showViews([]);
    // Its watch stops a moment after; the tab keeps its view.
    await act(async () => {
      await sleep(10);
    });
    await showViews(["back"]);
    await vi.waitFor(() => {
      expect(markRead.mock.calls).toStrictEqual([
        [shownChat, 1],
        [shownChat, 2],
      ]);
    });
  });

  it("marks nothing read from the view the tab kept of a chat, only once core's view of it is there", async () => {
    shownChat = "chat-3";
    let watches = 0;
    const markRead = vi.fn<(chatId: string) => Promise<number>>(
      async () => await Promise.resolve(0)
    );
    const chats = {
      watch: async (
        _chatId: string,
        _after: number | null,
        onUpdate: (update: ChatUpdate) => void
      ) => {
        watches += 1;
        // Coming back, core's watch hasn't answered yet.
        if (watches > 1) {
          return await Promise.withResolvers<never>().promise;
        }
        onUpdate({
          messages,
          partial: null,
          running: false,
          stopped: null,
          cutOff: false,
          checking: false,
          waiting: null,
          worked: [],
          seenUpTo: 2,
        });
        return await Promise.withResolvers<never>().promise;
      },
      markRead,
    };
    views = ["first"];
    await opened(chats);
    await vi.waitFor(() => {
      expect(markRead).toHaveBeenCalledOnce();
    });
    await showViews([]);
    await act(async () => {
      await sleep(10);
    });
    await showViews(["again"]);
    await act(async () => {
      await sleep(10);
    });

    expect({
      shown: document.body.textContent.includes("Answer 2"),
      marks: markRead.mock.calls.length,
    }).toStrictEqual({ shown: true, marks: 1 });
  });

  it("is live only while a watch that follows it has answered: not from the view kept of an earlier visit, after its connection dropped, or once following failed", async () => {
    shownChat = crypto.randomUUID();
    // No pause before following again.
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    onTestFinished(() => {
      random.mockRestore();
    });
    let refused = false;
    /** Each watch of the chat, as core was handed it. */
    const watches: (((next: ChatUpdate) => void) & Disposable)[] = [];
    const chats = {
      watch: async (
        _chatId: string,
        _after: number | null,
        update: ((next: ChatUpdate) => void) & Disposable
      ) => {
        await Promise.resolve();
        if (refused) {
          throw agentErrors.create("agent.chat_not_found");
        }
        watches.push(update);
        return {
          release: async () => {
            await Promise.resolve();
          },
          [Symbol.dispose]: () => {},
        };
      },
    };
    views = ["first"];
    await opened(chats, LivePage);
    /** Once core was asked to watch the chat `count` times. */
    const watched = async (count: number) => {
      await vi.waitFor(() => {
        expect(watches).toHaveLength(count);
      });
    };
    await watched(1);
    const working = { ...pageUpdate([1], false), running: true };
    const opening = await textAfter();
    const followed = await textAfter(() => {
      watches[0]?.(working);
    });
    const dropped = await textAfter(() => {
      watches[0]?.[Symbol.dispose]();
    });
    await watched(2);
    const again = await textAfter(() => {
      watches[1]?.(working);
    });
    // Left: its watch stops, and its last view is kept.
    await showViews([]);
    await act(async () => {
      await sleep(10);
    });
    await showViews(["back"]);
    await watched(3);
    const kept = await textAfter();
    const back = await textAfter(() => {
      watches[2]?.(working);
    });
    // Followed again after a drop, core refuses it for good.
    refused = true;
    await textAfter(() => {
      watches[2]?.[Symbol.dispose]();
    });
    await act(async () => {
      await sleep(10);
    });
    const failed = await textAfter();

    expect({
      opening,
      followed,
      dropped,
      again,
      kept,
      back,
      failed,
    }).toStrictEqual({
      opening: "not live",
      followed: "live",
      dropped: "not live",
      again: "live",
      kept: "not live",
      back: "live",
      failed: "not live",
    });
  });

  it("is live again once core answers a chat it couldn't be reached for", async () => {
    shownChat = crypto.randomUUID();
    const random = vi.spyOn(Math, "random").mockReturnValue(0);
    onTestFinished(() => {
      random.mockRestore();
    });
    const answers = Promise.withResolvers<true>();
    let tries = 0;
    const chats = {
      watch: async (
        _chatId: string,
        _after: number | null,
        onUpdate: (update: ChatUpdate) => void
      ) => {
        tries += 1;
        if (tries === 1) {
          throw new CoreTimeoutError(timeoutMs);
        }
        await answers.promise;
        onUpdate(pageUpdate([1, 2], false));
        return await Promise.withResolvers<never>().promise;
      },
    };
    views = ["first"];
    await opened(chats, FailureView);
    await vi.waitFor(() => {
      expect(document.body.textContent).not.toBe("no failure");
    });
    await textAfter(() => {
      answers.resolve(true);
    });
    await vi.waitFor(() => {
      expect(document.body.textContent).toBe("no failure");
    });
  });

  it("follows a chat the tab is starting once its question is done, even one that failed here though core made the chat, never not found meanwhile", async () => {
    shownChat = crypto.randomUUID();
    const followed: { gone: boolean | undefined; messages: number }[] = [];
    const Starting = () => {
      const { view, gone } = useFollowedChat(shownChat);
      followed.push({ gone, messages: view.messages.length });
      return null;
    };
    let watches = 0;
    const chats = {
      watch: async (
        _chatId: string,
        _after: number | null,
        onUpdate: (update: ChatUpdate) => void
      ) => {
        watches += 1;
        // Core has no such chat until its first question made it.
        if (watches === 1) {
          throw agentErrors.create("agent.chat_not_found");
        }
        onUpdate({
          messages,
          partial: null,
          running: false,
          stopped: null,
          cutOff: false,
          checking: false,
          waiting: null,
          worked: [],
          seenUpTo: 2,
        });
        return await Promise.withResolvers<never>().promise;
      },
    };
    starting(shownChat, { key: crypto.randomUUID(), title: "Question 1" });
    const core = {
      withSession: async <T,>(
        run: (session: { chats: typeof chats }) => Promise<T>
      ): Promise<T> => await run({ chats }),
    };
    const router = createRouter({
      routeTree: createRootRoute({ component: Starting }),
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
    await vi.waitFor(() => {
      expect(watches).toBe(1);
    });
    const meanwhile = followed.at(-1);
    // Its question failed here, its answer lost on the way: core made it.
    await act(async () => {
      startTried(shownChat);
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(followed.at(-1)?.messages).toBe(2);
    });

    expect({
      meanwhile,
      everGone: followed.some(({ gone }) => gone === true),
      watches,
    }).toStrictEqual({
      meanwhile: { gone: undefined, messages: 0 },
      everGone: false,
      watches: 2,
    });
  });

  it("opens a chat with more unread than core sends at once at its newest page, all of it new, and reads the unread before it back as the person scrolls up", async () => {
    shownChat = crypto.randomUUID();
    const kept: ChatView[] = [];
    const Reader = () => {
      const { view } = useFollowedChat(shownChat);
      kept.push(view);
      return null;
    };
    const asked: number[] = [];
    const chats = {
      watch: async (
        _chatId: string,
        _after: number | null,
        onUpdate: (next: ChatUpdate) => void
      ) => {
        onUpdate({
          messages: [message(7), message(8)],
          partial: null,
          running: false,
          stopped: null,
          cutOff: false,
          checking: false,
          waiting: null,
          worked: [],
          seenUpTo: 2,
          older: true,
        });
        return await Promise.withResolvers<never>().promise;
      },
      history: async (_chatId: string, before: number) => {
        asked.push(before);
        return await Promise.resolve({
          messages: [message(3), message(4), message(5), message(6)],
          older: true,
        });
      },
    };
    const core = {
      withSession: async <T,>(
        run: (session: { chats: typeof chats }) => Promise<T>
      ): Promise<T> => await run({ chats }),
    };
    const router = createRouter({
      routeTree: createRootRoute({ component: Reader }),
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
    await vi.waitFor(() => {
      expect(kept.at(-1)?.loaded).toBeTruthy();
    });
    const first = kept.at(-1);
    await act(async () => {
      await readOlder(shownChat);
    });
    const back = kept.at(-1);

    expect({
      opened: {
        ids: first?.messages.map(({ id }) => id),
        older: first?.older,
        seenUpTo: first?.seenUpTo,
      },
      asked,
      back: { ids: back?.messages.map(({ id }) => id), older: back?.older },
    }).toStrictEqual({
      opened: { ids: [7, 8], older: true, seenUpTo: 2 },
      asked: [7],
      back: { ids: [3, 4, 5, 6, 7, 8], older: true },
    });
  });

  it("reads a chat whole for a copy, back to its start, never drawing what it read, and none once a page can't be read", async () => {
    shownChat = crypto.randomUUID();
    const kept: ChatView[] = [];
    const Reader = () => {
      const { view } = useFollowedChat(shownChat);
      kept.push(view);
      return null;
    };
    const asked: number[] = [];
    let refusing = false;
    const chats = {
      watch: async (
        _chatId: string,
        _after: number | null,
        onUpdate: (next: ChatUpdate) => void
      ) => {
        onUpdate({
          messages: [message(100), message(101)],
          partial: null,
          running: false,
          stopped: null,
          cutOff: false,
          checking: false,
          waiting: null,
          worked: [],
          older: true,
        });
        return await Promise.withResolvers<never>().promise;
      },
      // A page of one message each, back to its start at 97; past it, none.
      history: async (_chatId: string, before: number) => {
        asked.push(before);
        if (refusing) {
          throw new Error("Out of reach");
        }
        return await Promise.resolve({
          messages: [message(before - 1)],
          older: before - 1 > 97,
        });
      },
    };
    const core = {
      withSession: async <T,>(
        run: (session: { chats: typeof chats }) => Promise<T>
      ): Promise<T> => await run({ chats }),
    };
    const router = createRouter({
      routeTree: createRootRoute({ component: Reader }),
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
    await vi.waitFor(() => {
      expect(kept.at(-1)?.loaded).toBeTruthy();
    });
    const whole = await readWhole(shownChat);
    const wholeAsked = asked.splice(0);
    refusing = true;
    const unread = await readWhole(shownChat);

    expect({
      whole: {
        ids: whole?.messages.map(({ id }) => id),
        older: whole?.older,
      },
      wholeAsked,
      unread,
      drawn: kept.at(-1)?.messages.map(({ id }) => id),
    }).toStrictEqual({
      whole: { ids: [97, 98, 99, 100, 101], older: false },
      wholeAsked: [100, 99, 98],
      unread: undefined,
      drawn: [100, 101],
    });
  });

  it("puts an earlier page before the messages it has while new ones come live, keeping both", async () => {
    shownChat = crypto.randomUUID();
    const seen: number[][] = [];
    const Reader = () => {
      const { view } = useFollowedChat(shownChat);
      seen.push(view.messages.map(({ id }) => id));
      return null;
    };

    const page = Promise.withResolvers<{
      messages: ChatMessage[];
      older: boolean;
    }>();
    let push: ((update: ChatUpdate) => void) | undefined;
    const asked: number[] = [];
    const chats = {
      watch: async (
        _chatId: string,
        _after: number | null,
        onUpdate: (next: ChatUpdate) => void
      ) => {
        push = onUpdate;
        onUpdate(pageUpdate([3, 4], true));
        return await Promise.withResolvers<never>().promise;
      },
      history: async (_chatId: string, before: number) => {
        asked.push(before);
        return await page.promise;
      },
    };
    const core = {
      withSession: async <T,>(
        run: (session: { chats: typeof chats }) => Promise<T>
      ): Promise<T> => await run({ chats }),
    };
    const router = createRouter({
      routeTree: createRootRoute({ component: Reader }),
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
    await vi.waitFor(() => {
      expect(seen.at(-1)).toStrictEqual([3, 4]);
    });
    let read: Promise<void> | undefined;
    await act(async () => {
      read = readOlder(shownChat);
      // A second read while the first goes is the same read.
      void readOlder(shownChat);
      // An answer comes live meanwhile.
      push?.(pageUpdate([5, 6]));
      await Promise.resolve();
    });
    const meanwhile = seen.at(-1);
    await act(async () => {
      page.resolve({ messages: [message(1), message(2)], older: false });
      await read;
    });

    expect({ asked, meanwhile, after: seen.at(-1) }).toStrictEqual({
      asked: [3],
      meanwhile: [3, 4, 5, 6],
      after: [1, 2, 3, 4, 5, 6],
    });
  });

  it("says an earlier page didn't load, keeps what it has, and reads it on the next try", async () => {
    shownChat = crypto.randomUUID();
    const seen: { ids: number[]; failed: boolean; reading: boolean }[] = [];
    const Reader = () => {
      const { view, olderFailed, readingOlder } = useFollowedChat(shownChat);
      seen.push({
        ids: view.messages.map(({ id }) => id),
        failed: olderFailed === true,
        reading: readingOlder === true,
      });
      return null;
    };
    let reads = 0;
    const chats = {
      watch: async (
        _chatId: string,
        _after: number | null,
        onUpdate: (next: ChatUpdate) => void
      ) => {
        onUpdate({
          messages: [message(3), message(4)],
          older: true,
          partial: null,
          running: false,
          stopped: null,
          cutOff: false,
          checking: false,
          waiting: null,
          worked: [],
          seenUpTo: 4,
        });
        return await Promise.withResolvers<never>().promise;
      },
      history: async () => {
        reads += 1;
        if (reads === 1) {
          throw new Error("Grasp can't be reached right now.");
        }
        return await Promise.resolve({
          messages: [message(1), message(2)],
          older: false,
        });
      },
    };
    const core = {
      withSession: async <T,>(
        run: (session: { chats: typeof chats }) => Promise<T>
      ): Promise<T> => await run({ chats }),
    };
    const router = createRouter({
      routeTree: createRootRoute({ component: Reader }),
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
    await vi.waitFor(() => {
      expect(seen.at(-1)?.ids).toStrictEqual([3, 4]);
    });
    await act(async () => {
      await readOlder(shownChat);
    });
    const failed = seen.at(-1);
    await act(async () => {
      await readOlder(shownChat);
    });

    expect({ failed, after: seen.at(-1), reads }).toStrictEqual({
      failed: { ids: [3, 4], failed: true, reading: false },
      after: { ids: [1, 2, 3, 4], failed: false, reading: false },
      reads: 2,
    });
  });
});
