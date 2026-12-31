// @vitest-environment happy-dom
import { chatListPage } from "@grasp-os/shared/chat";
import type {
  ChatListOptions,
  ChatListUpdate,
  ChatSearchHit,
  ChatSummary,
} from "@grasp-os/shared/chat";
import { AppShellSidebar } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { setActiveChat } from "../active-chat.ts";
import { ChatSwitcherProvider, useChatsSearch } from "./chat-switcher.tsx";
import type { LoadWindow } from "./chat-switcher.tsx";

// The ⌘K window against core's chats as the page reaches them over RPC,
// faked, beside the frame's sidebar, whose search keys are the window's:
// it opens with the keys on any page, the chat's box too, lists the person's chats by
// when they were last used, narrows them by title at once as the person
// types, then to what core found was said, showing where, each chat as
// core lists it now; and the same keys close it again.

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

// The window's code, which loads the first time it opens: fetched while this
// file loads, before any hook or test runs, so none of the time one is given
// goes to it, however busy the machine is.
const { ChatWindow } = await import("./chat-window.tsx");

let root: Root | undefined;

const today = new Date().toISOString();

/** A chat of today's, last active `minutesAgo` before the test began. */
const chat = (id: string, title: string, minutesAgo = 0): ChatSummary => ({
  id,
  title,
  createdAt: today,
  lastAt: new Date(Date.parse(today) - minutesAgo * 60_000).toISOString(),
  running: false,
  waiting: false,
  unread: false,
  make: null,
  madeAgentId: null,
  archived: false,
  about: null,
  planMode: false,
});

/** The frame's sidebar, its search the chats window, as app-sidebar.tsx wires it. */
const Sidebar = () => (
  <SidebarProvider>
    <AppShellSidebar {...useChatsSearch()}>
      <nav aria-label="Main" />
    </AppShellSidebar>
  </SidebarProvider>
);

const board = chat("board", "Board report");
const lease = chat("lease", "Lease of the office", 1);
const travel = chat("travel", "Trip to Lyon", 2);

/**
 * A page in the frame, with nothing of the chats on it, whose core pushes
 * `listed`, its first page, and counts `archivedCount` archived chats,
 * lists the archived ones as `archived` answers and each page of the rest
 * after the first as `older` does, and finds `found` for any search.
 */
const shown = async ({
  found = async () => await Promise.resolve([]),
  listed = [board, lease, travel],
  archived = async () => await Promise.resolve([]),
  archivedCount = 0,
  older = () => [],
  archive = () => {
    // Nothing kept of it.
  },
  searchComplete = true,
  load,
}: {
  found?: (query: string) => Promise<ChatSearchHit[]>;
  listed?: ChatSummary[];
  archived?: () => Promise<ChatSummary[]>;
  archivedCount?: number;
  older?: (before: ChatListOptions["before"]) => ChatSummary[];
  archive?: (chatId: string) => void;
  searchComplete?: boolean;
  load?: LoadWindow;
} = {}) => {
  const asked: string[] = [];
  const pushed: { to?: (update: ChatListUpdate) => void } = {};
  const chats = {
    watchList: async (onUpdate: (update: ChatListUpdate) => void) => {
      pushed.to = onUpdate;
      onUpdate({
        kind: "first",
        chats: listed,
        archived: archivedCount,
        searchComplete,
      });
      return await Promise.resolve({
        release: async () => {
          await Promise.resolve();
        },
        [Symbol.dispose]: () => {
          // Nothing more is pushed.
        },
      });
    },
    archive: async (chatId: string) => {
      archive(chatId);
      await Promise.resolve();
    },
    list: async (options: ChatListOptions = {}) =>
      options.archived === true
        ? await archived()
        : await Promise.resolve(older(options.before)),
    search: async (query: string) => {
      asked.push(query);
      return await found(query);
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: { chats: typeof chats }) => Promise<T>
    ): Promise<T> => await action({ chats }),
  };
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => (
        <ChatSwitcherProvider load={load}>
          <Sidebar />
          <p>Any page</p>
        </ChatSwitcherProvider>
      ),
    }),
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
  return {
    asked,
    /** Core pushes that these chats left the list, deleted or archived elsewhere. */
    removed: async (...removed: string[]) => {
      await act(async () => {
        pushed.to?.({
          kind: "changed",
          chats: [],
          removed,
          archived: 0,
          searchComplete: true,
        });
        await Promise.resolve();
      });
    },
    /** Core pushes that search covers all the person said again. */
    complete: async () => {
      await act(async () => {
        pushed.to?.({
          kind: "changed",
          chats: [],
          removed: [],
          archived: 0,
          searchComplete: true,
        });
        await Promise.resolve();
      });
    },
  };
};

const dialog = (): HTMLElement | null =>
  document.querySelector<HTMLElement>('[role="dialog"]');

/**
 * The chats the window lists, each as its title and any line found under
 * it, under the day they were used; when it was, left out, and the
 * window's own rows ("New chat", "Archived") too.
 */
/** The rows the window's own places take: not chats. */
const placeRows = new Set([
  "new",
  "archived",
  "back",
  "retry-search",
  "more-chats",
  "more-chats-retry",
]);

const rows = (): string[] =>
  [...(dialog()?.querySelectorAll('[role="option"]') ?? [])]
    .filter(
      (row) =>
        !(
          row instanceof HTMLElement &&
          placeRows.has(row.dataset.commandValue ?? "")
        )
    )
    .map((row) => {
      const read = row.cloneNode(true);
      if (!(read instanceof HTMLElement)) {
        return "";
      }
      for (const time of read.querySelectorAll("time")) {
        time.remove();
      }
      return (read.textContent ?? "").trim();
    });

/** Chooses the window's row `value` ("archived", "back", a chat's ID), as a click would. */
const choose = async (value: string): Promise<void> => {
  // Once it is there: Archived shows once the archived chats are counted.
  const row = await vi.waitFor(() => {
    const found = dialog()?.querySelector<HTMLElement>(
      `[data-command-value="${value}"]`
    );
    if (found === null || found === undefined) {
      throw new Error(`The window has no row ${value}`);
    }
    return found;
  });
  await act(async () => {
    row.click();
    await Promise.resolve();
  });
};

/** Lets what was started settle: core's answers, and what they set. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/** Presses `init` where the focus is, as the keyboard does (Ctrl K for ⌘K: the test's window is no Mac). */
const press = async (init: KeyboardEventInit): Promise<void> => {
  await act(async () => {
    (document.activeElement ?? document.body).dispatchEvent(
      new KeyboardEvent("keydown", { ...init, bubbles: true })
    );
    await Promise.resolve();
  });
};

/** Opens the window with `keys`, once it has loaded and read the chats. */
const openWindow = async (keys: KeyboardEventInit): Promise<void> => {
  await press(keys);
  await vi.waitFor(() => {
    expect(rows().length).toBeGreaterThan(0);
  });
};

/** Types `text` into the window's search, as a person would. */
const type = async (text: string): Promise<void> => {
  const input = dialog()?.querySelector<HTMLInputElement>('[role="combobox"]');
  if (input === undefined || input === null) {
    throw new Error("The window has no search");
  }
  await act(async () => {
    // React tracks the value it set: the element's own setter, as typing
    // goes through, is what it hears change.
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(input, text);
    input.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

const retry = () =>
  dialog()?.querySelector('[data-command-value="more-chats-retry"]');

const line = () =>
  dialog()?.textContent?.includes(
    "Search doesn't cover your most recent messages. Delete chats you no longer need to make room."
  );

const search = () =>
  dialog()?.querySelector('[role="combobox"]')?.getAttribute("aria-label");

/** The row the arrows and the pointer are on, which Enter opens. */
const highlighted = () =>
  dialog()?.querySelector<HTMLElement>("[data-highlighted]")?.dataset
    .commandValue;

/** What the page's live regions have said: UI SDK's pair, which Damsko's `announce` speaks through. */
const said = (): string[] =>
  [...document.querySelectorAll("[data-ui-sdk-announcer]")].map((region) =>
    region.textContent.trim()
  );

/** What stands at the end of chat `id`'s row. */
const endOf = (id: string) => {
  const row = dialog()?.querySelector(`[data-command-value="${id}"]`);
  return {
    working: row?.querySelector("[data-slot=agent-indicator]") !== null,
    waiting: row?.textContent?.includes("Waiting for you") === true,
    when: row?.querySelector("time") !== null,
  };
};

describe("the chats window", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    setActiveChat(undefined, "chat");
    root = undefined;
    document.body.replaceChildren();
  });

  it("opens with ⌘K on the person's chats, and narrows them by title, then by what core found was said", async () => {
    const answer = Promise.withResolvers<ChatSearchHit[]>();
    const { asked } = await shown({
      found: async () => await answer.promise,
    });
    expect(dialog()).toBeNull();

    await openWindow({ key: "k", ctrlKey: true });
    expect(rows()).toStrictEqual([
      "Board report",
      "Lease of the office",
      "Trip to Lyon",
    ]);

    // By title at once, before core has looked through what was said,
    // the words typed marked in it.
    await type("lea ease");
    expect({
      rows: rows(),
      marked: dialog()?.querySelector("mark")?.textContent,
    }).toStrictEqual({ rows: ["Lease of the office"], marked: "Lease" });
    await type("lease");
    await vi.waitFor(() => {
      expect(asked).toStrictEqual(["lease"]);
    });

    await act(async () => {
      answer.resolve([
        {
          chat: board,
          said: { before: "…the ", found: "lease", after: " ends in March" },
        },
        { chat: lease, said: null },
      ]);
      await answer.promise;
    });
    expect(rows()).toStrictEqual([
      "Board report…the lease ends in March",
      "Lease of the office",
    ]);
    expect(dialog()?.querySelector("mark")?.textContent).toBe("lease");
  });

  it("opens already searching for what was typed while its code loaded, and no longer the next time", async () => {
    const code = Promise.withResolvers<typeof ChatWindow>();
    const { asked } = await shown({
      found: async () => await Promise.resolve([{ chat: lease, said: null }]),
      load: async () => await code.promise,
    });
    await press({ key: "k", ctrlKey: true });
    await press({ key: "l" });
    await press({ key: "e" });
    await act(async () => {
      code.resolve(ChatWindow);
      await code.promise;
    });
    await vi.waitFor(() => {
      expect(rows()).toStrictEqual(["Lease of the office"]);
      expect(asked).toStrictEqual(["le"]);
    });

    await press({ key: "k", ctrlKey: true });
    await vi.waitFor(() => {
      expect(dialog()).toBeNull();
    });
    await press({ key: "k", ctrlKey: true });
    expect(rows()).toHaveLength(3);
  });

  it("opens with no row highlighted, moves the highlight with the arrows from New chat down the chats and back, and closes on Escape", async () => {
    await shown();
    await openWindow({ key: "k", ctrlKey: true });
    expect(highlighted()).toBeUndefined();

    await press({ key: "ArrowDown" });
    await press({ key: "ArrowDown" });
    await press({ key: "ArrowDown" });
    expect(highlighted()).toBe("lease");
    await press({ key: "ArrowUp" });
    expect(highlighted()).toBe("board");

    await press({ key: "Escape" });
    await vi.waitFor(() => {
      expect(dialog()).toBeNull();
    });
  });

  it("tells a screen reader which chat is open on the page, and no other", async () => {
    setActiveChat("lease", "chat");
    await shown();
    await openWindow({ key: "k", ctrlKey: true });

    expect(
      [
        ...(dialog()?.querySelectorAll<HTMLElement>('[aria-current="true"]') ??
          []),
      ].map((row) => row.dataset.commandValue)
    ).toStrictEqual(["lease"]);
  });

  it("says plainly when no chat has the words, on the page and to a screen reader, and how many it found when some do", async () => {
    await shown({
      found: async (query) =>
        await Promise.resolve(
          query === "lyon" ? [{ chat: travel, said: null }] : []
        ),
    });
    await openWindow({ key: "k", ctrlKey: true });

    await type("zebra");
    await vi.waitFor(() => {
      expect(rows()).toStrictEqual([]);
      expect(dialog()?.textContent).toContain("No chat has that.");
      expect(said()).toContain("No chat has that.");
    });

    await type("lyon");
    await vi.waitFor(() => {
      expect(rows()).toStrictEqual(["Trip to Lyon"]);
      expect(said()).toContain("1 chat found");
    });
  });

  it("ends a chat's row with the Working mark while it works, Waiting for you while it waits on its person's OK, and when it was used otherwise; the Working mark first, should a list say both", async () => {
    await shown({
      listed: [
        { ...board, running: true },
        { ...lease, waiting: true },
        travel,
        { ...chat("both", "Quarter close", 3), running: true, waiting: true },
      ],
    });
    await openWindow({ key: "k", ctrlKey: true });
    expect({
      working: endOf("board"),
      waiting: endOf("lease"),
      idle: endOf("travel"),
      both: endOf("both"),
    }).toStrictEqual({
      working: { working: true, waiting: false, when: false },
      waiting: { working: false, waiting: true, when: false },
      idle: { working: false, waiting: false, when: true },
      both: { working: true, waiting: false, when: false },
    });
  });

  it("shows a chat found as core lists it now, renamed since", async () => {
    const renamed = { ...lease, title: "Office lease 2027" };
    await shown({
      found: async () => await Promise.resolve([{ chat: lease, said: null }]),
      listed: [board, renamed, travel],
    });
    await openWindow({ key: "k", ctrlKey: true });
    await type("office");
    await vi.waitFor(() => {
      expect(rows()).toStrictEqual(["Office lease 2027"]);
    });
  });

  it("lists older chats a page at a time as the person scrolls to the end, each once, and nothing more once they all came", async () => {
    const all = Array.from({ length: chatListPage + 10 }, (_, at) =>
      chat(`chat-${String(at).padStart(2, "0")}`, `Chat ${at}`, at)
    );
    const asked: string[] = [];
    await shown({
      listed: all.slice(0, chatListPage),
      older: (before) => {
        asked.push(before?.id ?? "start");
        const from = all.findIndex(({ id }) => id === before?.id) + 1;
        return all.slice(from, from + chatListPage);
      },
    });
    await openWindow({ key: "k", ctrlKey: true });

    await vi.waitFor(() => {
      expect(rows()).toHaveLength(all.length);
    });
    await settled();
    expect({
      rows: rows(),
      asked,
      more: dialog()?.querySelector('[data-command-value="more-chats"]'),
    }).toStrictEqual({
      rows: all.map(({ title }) => title),
      asked: [`chat-${chatListPage - 1}`],
      more: null,
    });
  });

  it("asks once for a page that couldn't be read, then again only as the person tries again, which lists it", async () => {
    const all = Array.from({ length: chatListPage + 10 }, (_, at) =>
      chat(`chat-${String(at).padStart(2, "0")}`, `Chat ${at}`, at)
    );
    const asked: string[] = [];
    await shown({
      listed: all.slice(0, chatListPage),
      older: (before) => {
        asked.push(before?.id ?? "start");
        if (asked.length === 1) {
          throw new Error("Network connection lost.");
        }
        return all.slice(chatListPage);
      },
    });
    await openWindow({ key: "k", ctrlKey: true });
    await vi.waitFor(() => {
      expect(retry()?.textContent).toContain("Couldn't load more. Try again");
    });
    // However long it stands there, drawn again or not.
    for (let turn = 0; turn < 5; turn += 1) {
      // oxlint-disable-next-line no-await-in-loop -- one turn after another
      await settled();
    }
    const failed = [...asked];

    await choose("more-chats-retry");
    await vi.waitFor(() => {
      expect(rows()).toHaveLength(all.length);
    });
    expect({ failed, asked, retry: retry() }).toStrictEqual({
      failed: [`chat-${chatListPage - 1}`],
      asked: [`chat-${chatListPage - 1}`, `chat-${chatListPage - 1}`],
      retry: null,
    });
  });

  it("takes a chat out of a search's results once it was deleted or archived elsewhere, whether its page was read or not", async () => {
    const old = chat("old", "Old lease", 3);
    const { removed } = await shown({
      found: async () =>
        await Promise.resolve([
          { chat: lease, said: null },
          { chat: old, said: null },
        ]),
      listed: [board, lease],
    });
    await openWindow({ key: "k", ctrlKey: true });
    await type("lease");
    await vi.waitFor(() => {
      expect(rows()).toStrictEqual(["Lease of the office", "Old lease"]);
    });

    await removed(lease.id, old.id);

    await vi.waitFor(() => {
      expect(rows()).toStrictEqual([]);
    });
  });

  it("says, while searching, that search doesn't cover the newest messages while core says so, and once it covers them, says no more and searches again", async () => {
    // What core finds: the lease, and the trip by what was said in it;
    // then also the board report, once what was said in it is indexed.
    const indexed = { board: false };
    const { complete } = await shown({
      found: async () =>
        await Promise.resolve([
          { chat: lease, said: null },
          {
            chat: travel,
            said: { before: "a ", found: "lease", after: " car" },
          },
          ...(indexed.board
            ? [
                {
                  chat: board,
                  said: { before: "the ", found: "lease", after: " ends" },
                },
              ]
            : []),
        ]),
      searchComplete: false,
    });
    await openWindow({ key: "k", ctrlKey: true });
    const atRest = line();
    await type("lease");
    // Core's answer, not the titles alone.
    await vi.waitFor(() => {
      expect(rows()).toStrictEqual([
        "Lease of the office",
        "Trip to Lyona lease car",
      ]);
    });
    const searching = line();

    indexed.board = true;
    await complete();

    await vi.waitFor(() => {
      expect(rows()).toStrictEqual([
        "Lease of the office",
        "Trip to Lyona lease car",
        "Board reportthe lease ends",
      ]);
    });
    expect({ atRest, searching, covered: line() }).toStrictEqual({
      atRest: false,
      searching: true,
      covered: false,
    });
  });

  it("lists what a search asked again by itself finds, after one that failed", async () => {
    const core = { away: true };
    const { complete } = await shown({
      found: async () => {
        await Promise.resolve();
        if (core.away) {
          throw new Error("Out of reach.");
        }
        return [{ chat: lease, said: null }];
      },
      searchComplete: false,
    });
    await openWindow({ key: "k", ctrlKey: true });
    await type("lease");
    const failed = await vi.waitFor(() => {
      const row = dialog()?.querySelector(
        '[data-command-value="retry-search"]'
      );
      if (row === null || row === undefined) {
        throw new Error("No way to search again");
      }
      return rows();
    });
    core.away = false;
    await complete();

    await vi.waitFor(() => {
      expect(rows()).toStrictEqual(["Lease of the office"]);
    });
    expect(failed).toStrictEqual([]);
  });

  it("takes a chat archived from a search's results out of them", async () => {
    const archivedIds = new Set<string>();
    await shown({
      found: async () =>
        await Promise.resolve([
          {
            chat: { ...lease, archived: archivedIds.has(lease.id) },
            said: null,
          },
        ]),
      listed: [board],
      archive: (chatId) => {
        archivedIds.add(chatId);
      },
    });
    await openWindow({ key: "k", ctrlKey: true });
    await type("lease");
    await vi.waitFor(() => {
      expect(rows()).toStrictEqual(["Lease of the office"]);
    });

    // Its actions, from the field, as the arrow toward the line's end opens them.
    await press({ key: "ArrowRight" });
    const archive = await vi.waitFor(() => {
      const item = [...document.querySelectorAll('[role="menuitem"]')].find(
        (each) => each.textContent?.trim() === "Archive"
      );
      if (!(item instanceof HTMLElement)) {
        throw new TypeError("No Archive in the row's actions");
      }
      return item;
    });
    await act(async () => {
      archive.click();
      await Promise.resolve();
    });

    await vi.waitFor(() => {
      expect(rows()).toStrictEqual([]);
    });
    expect([...archivedIds]).toStrictEqual([lease.id]);
  });

  it("comes back from Rename with that chat's row highlighted, but leaves a search's first and the next opening's none", async () => {
    await shown({
      found: async () =>
        await Promise.resolve(
          [lease, board, travel].map((each) => ({
            chat: each,
            said: null,
          }))
        ),
    });
    await openWindow({ key: "k", ctrlKey: true });
    const more = dialog()?.querySelector<HTMLElement>(
      '[data-command-value="travel"] button'
    );
    await act(async () => {
      more?.click();
      await Promise.resolve();
    });
    const rename = await vi.waitFor(() => {
      const found = [
        ...document.querySelectorAll<HTMLElement>('[role="menuitem"]'),
      ].find((item) => item.textContent === "Rename");
      if (found === undefined) {
        throw new Error("The row has no Rename");
      }
      return found;
    });
    await act(async () => {
      rename.click();
      await Promise.resolve();
    });
    await vi.waitFor(() => {
      expect(dialog()?.textContent).toContain("Rename chat");
    });
    await press({ key: "Escape" });
    await vi.waitFor(() => {
      expect(highlighted()).toBe("travel");
    });

    await type("lease");
    await vi.waitFor(() => {
      expect(rows()).toHaveLength(3);
    });
    expect(highlighted()).toBe("lease");

    // The first Escape empties the search, the second closes the window.
    await press({ key: "Escape" });
    await press({ key: "Escape" });
    await vi.waitFor(() => {
      expect(dialog()).toBeNull();
    });
    await openWindow({ key: "k", ctrlKey: true });
    expect(highlighted()).toBeUndefined();
  });

  it("shows a chat core found further down than the pages read, and no archived one among the rest", async () => {
    const old = { ...chat("old", "Old lease"), archived: true };
    await shown({
      found: async () =>
        await Promise.resolve([
          { chat: lease, said: null },
          { chat: old, said: null },
        ]),
      listed: [board],
    });
    await openWindow({ key: "k", ctrlKey: true });
    await type("lease");
    await vi.waitFor(() => {
      expect(rows()).toStrictEqual(["Lease of the office"]);
    });
  });

  it("lists the archived chats alone, never the rest's rows meanwhile, and drops a list that comes late", async () => {
    const late = Promise.withResolvers<ChatSummary[]>();
    const old = { ...chat("old", "Old budget"), archived: true };
    await shown({ archived: async () => await late.promise, archivedCount: 1 });
    await openWindow({ key: "k", ctrlKey: true });

    await choose("archived");
    const whileArchivedRead = rows();
    await choose("back");
    await vi.waitFor(() => {
      expect(rows()).toHaveLength(3);
    });
    await act(async () => {
      late.resolve([old]);
      await late.promise;
    });
    await settled();

    expect({ whileArchivedRead, back: rows() }).toStrictEqual({
      whileArchivedRead: [],
      back: ["Board report", "Lease of the office", "Trip to Lyon"],
    });
  });

  it("counts the archived chats in the search's name only once their list has come", async () => {
    const later = Promise.withResolvers<ChatSummary[]>();
    const old = { ...chat("old", "Old budget"), archived: true };
    await shown({
      archived: async () => await later.promise,
      archivedCount: 1,
    });
    await openWindow({ key: "k", ctrlKey: true });

    await choose("archived");
    const whileRead = search();
    await act(async () => {
      later.resolve([old]);
      await later.promise;
    });
    await settled();

    expect({ whileRead, read: search() }).toStrictEqual({
      whileRead: "Archived chats",
      read: "1 archived chat",
    });
  });

  it("opens with ⌘K from rich text such as the chat's box, which binds no ⌘K of its own, and closes again with the same keys", async () => {
    await shown();
    const editor = document.createElement("div");
    editor.contentEditable = "true";
    document.body.append(editor);
    editor.focus();

    await openWindow({ key: "k", ctrlKey: true });
    // The same keys again, the focus now in the window, close it.
    await press({ key: "k", ctrlKey: true });
    await vi.waitFor(() => {
      expect(dialog()).toBeNull();
    });
  });
});
