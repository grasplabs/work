// @vitest-environment happy-dom
import { chatListPage } from "@grasp-os/shared/chat";
import type { ChatListOptions, ChatSummary } from "@grasp-os/shared/chat";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRouter,
} from "@tanstack/react-router";
import { act, useEffect } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { useChatPages } from "./chat-pages.ts";
import type { ChatPages } from "./chat-pages.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

/** The list as the hook gives it, each time it is drawn. */
const seen: { pages?: ChatPages } = {};

const archived = { archived: true };

const Archived = () => {
  const list = useChatPages(archived);
  useEffect(() => {
    seen.pages = list;
  });
  return null;
};

const chatOf = (id: string): ChatSummary => ({
  id,
  title: id,
  createdAt: "2026-11-01T08:00:00.000Z",
  lastAt: "2026-11-01T08:00:00.000Z",
  running: false,
  waiting: false,
  unread: false,
  make: null,
  madeAgentId: null,
  archived: true,
  about: null,
  planMode: false,
});

const pages = (): ChatPages => {
  if (seen.pages === undefined) {
    throw new Error("Nothing drawn");
  }
  return seen.pages;
};

describe("a list of chats read a page at a time", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("drops a page that comes after the list was read again, asked for by a step that began before the page was", async () => {
    const first = Array.from({ length: chatListPage }, (_, at) =>
      chatOf(`chat-${at}`)
    );
    const next = Promise.withResolvers<ChatSummary[]>();
    let restored = false;
    const core = {
      withSession: async (
        action: (session: {
          chats: { list: (options: ChatListOptions) => Promise<ChatSummary[]> };
        }) => Promise<ChatSummary[]>
      ) =>
        await action({
          chats: {
            list: async ({ before }) =>
              await (before === undefined
                ? Promise.resolve(restored ? first.slice(1) : first)
                : next.promise),
          },
        }),
    };
    const router = createRouter({
      routeTree: createRootRoute({ component: Archived }),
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
    await act(async () => {
      pages().reload();
      await Promise.resolve();
    });
    // A chat is being restored, and reads the list again once it was; the
    // person scrolls to the list's end meanwhile.
    const { reload } = pages();
    act(() => {
      pages().readMore();
    });
    restored = true;
    await act(async () => {
      reload();
      await Promise.resolve();
    });
    await act(async () => {
      next.resolve([chatOf("older")]);
      await next.promise;
    });

    expect(pages().chats?.map(({ id }) => id)).toStrictEqual(
      first.slice(1).map(({ id }) => id)
    );
  });
});
