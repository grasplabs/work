// @vitest-environment happy-dom
import { chatListPage, listOrder } from "@grasp-os/shared/chat";
import type { ChatListOptions, ChatSummary } from "@grasp-os/shared/chat";
import type { Project } from "@grasp-os/shared/projects";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRouteWithContext,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { ProjectChatList } from "./project-chats.tsx";

// A project's chats on its Chats tab, past their first page: read a page at
// a time as the person scrolls, from the first page the route reads, which
// it reads again after each change. Taking one out keeps the person where
// they were, and what moved into the pages they had read meanwhile shows.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** Every mark the list watches is in view as soon as it is watched: the person scrolled to it. */
class InView {
  readonly #heard: (entries: { isIntersecting: boolean }[]) => void;
  #watching = false;

  constructor(heard: (entries: { isIntersecting: boolean }[]) => void) {
    this.#heard = heard;
  }

  observe(): void {
    this.#watching = true;
    queueMicrotask(() => {
      if (this.#watching) {
        this.#heard([{ isIntersecting: true }]);
      }
    });
  }

  unobserve(): void {
    this.#watching = false;
  }

  disconnect(): void {
    this.#watching = false;
  }
}
Reflect.set(globalThis, "IntersectionObserver", InView);

let root: Root | undefined;

/** Chat `n` of the project's, active `n` minutes before noon, so it stands nth. */
const nth = (n: number, id = `chat-${String(n).padStart(2, "0")}`) => ({
  id,
  title: `Chat ${id}`,
  createdAt: "2026-11-01T10:00:00.000Z",
  lastAt: new Date(Date.UTC(2026, 10, 1, 12) - n * 60_000).toISOString(),
  running: false,
  unread: false,
  make: null,
  archived: false,
});

// SAFETY: the list reads only the project's ID.
// oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
const project = { id: "project-1" } as Project;

/**
 * The project's chats as core keeps them (`filed`), a page at a time as
 * `chats.list` gives them, and taken out as `setProject` does, which runs
 * `meanwhile` too, as a change elsewhere.
 */
const coreWith = (filed: ChatSummary[], meanwhile: () => void) => {
  const asked: string[] = [];
  /**
   * What a page after the first waits on, while the test holds it, and
   * how many such pages fail.
   */
  const held: { until?: Promise<boolean>; failing: number } = { failing: 0 };
  const chats = {
    list: async ({ before }: ChatListOptions = {}) => {
      asked.push(before?.id ?? "start");
      if (before !== undefined) {
        await held.until;
        if (held.failing > 0) {
          held.failing -= 1;
          throw new Error("Network connection lost.");
        }
      }
      const sorted = filed.toSorted(listOrder);
      const from =
        before === undefined
          ? 0
          : sorted.findIndex((chat) => listOrder(chat, before) > 0);
      return await Promise.resolve(
        from === -1 ? [] : sorted.slice(from, from + chatListPage)
      );
    },
    setProject: async (chatId: string) => {
      filed.splice(
        filed.findIndex(({ id }) => id === chatId),
        1
      );
      meanwhile();
      await Promise.resolve();
    },
  };
  return {
    asked,
    held,
    core: {
      withSession: async <T,>(
        run: (session: { chats: typeof chats }) => Promise<T>
      ): Promise<T> => await run({ chats }),
    },
  };
};

type Core = ReturnType<typeof coreWith>["core"];

/** The Chats tab, its first page read as the route's loader reads it. */
const tab = createRootRouteWithContext<{ core: Core }>()({
  loader: async ({ context }) =>
    await context.core.withSession(
      async (session) => await session.chats.list({ project: project.id })
    ),
  component: () => (
    <ProjectChatList chats={tab.useLoaderData()} project={project} />
  ),
});

const shown = async (core: Core) => {
  const router = createRouter({
    routeTree: tab,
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
};

/** How many times the page says a read couldn't be done. */
const said = () =>
  (document.body.textContent?.match(/Couldn't load more\. Try again/gu) ?? [])
    .length;

/** The chats the tab lists, by ID, in order. */
const listed = (): string[] =>
  [...document.querySelectorAll<HTMLElement>("a[href^='/chats/']")].map(
    (link) => link.getAttribute("href")?.slice("/chats/".length) ?? ""
  );

describe("a project's chats past their first page", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("keep the person's place when one is taken out, with one that moved into the pages they had read meanwhile", async () => {
    const filed = Array.from({ length: chatListPage + 20 }, (_, n) => nth(n));
    // Filed meanwhile from another tab, last active long ago: it stands
    // among the second page, which the person had read.
    const newcomer = nth(55.5, "chat-newcomer");
    const { core, asked, held } = coreWith(filed, () => {
      filed.push(newcomer);
    });
    await shown(core);
    await vi.waitFor(() => {
      expect(listed()).toHaveLength(chatListPage + 20);
    });

    const row = document
      .querySelector("a[href='/chats/chat-60']")
      ?.closest("[data-slot=item]");
    const takeOut = [...(row?.querySelectorAll("button") ?? [])].find(
      (button) => button.textContent.trim() === "Take out"
    );
    // The pages after the first held as it is read again: the person's
    // place stands meanwhile, the chat taken out gone from it.
    const release = Promise.withResolvers<boolean>();
    held.until = release.promise;
    await act(async () => {
      takeOut?.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(asked).toHaveLength(4);
    });
    const meanwhile = listed();
    await act(async () => {
      release.resolve(true);
      await release.promise;
    });

    const expected = filed.toSorted(listOrder).map(({ id }) => id);
    await vi.waitFor(() => {
      expect(listed()).toStrictEqual(expected);
    });
    expect({
      meanwhile: [meanwhile.length, meanwhile.includes("chat-60")],
      taken: listed().includes("chat-60"),
      newcomer: listed().indexOf("chat-newcomer"),
      // The first page, the second as they scrolled; then the first again,
      // as the route reads it, and on through where they had read.
      asked,
    }).toStrictEqual({
      meanwhile: [chatListPage + 19, false],
      taken: false,
      newcomer: 56,
      asked: ["start", "chat-49", "start", "chat-49"],
    });
  });

  it("say once that the pages read again after a change couldn't be read, and read them again from the start when the person tries again", async () => {
    const filed = Array.from({ length: chatListPage + 20 }, (_, n) => nth(n));
    const { core, asked, held } = coreWith(filed, () => {
      // Nothing else changes.
    });
    await shown(core);
    await vi.waitFor(() => {
      expect(listed()).toHaveLength(chatListPage + 20);
    });
    held.failing = 1;
    const takeOut = [
      ...(document
        .querySelector("a[href='/chats/chat-60']")
        ?.closest("[data-slot=item]")
        ?.querySelectorAll("button") ?? []),
    ].find((button) => button.textContent.trim() === "Take out");
    await act(async () => {
      takeOut?.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(said()).toBe(1);
    });
    const retry = [...document.querySelectorAll("button")].find(
      (button) => button.textContent.trim() === "Couldn't load more. Try again"
    );
    const before = asked.length;

    await act(async () => {
      retry?.click();
      await Promise.resolve();
    });

    await vi.waitFor(() => {
      expect(listed()).toHaveLength(chatListPage + 19);
    });
    expect({ again: asked.slice(before), said: said() }).toStrictEqual({
      again: ["start", "chat-49"],
      said: 0,
    });
  });
});
