import { agentErrors } from "@grasp-os/shared/agent";
import { chatListPage } from "@grasp-os/shared/chat";
import type {
  ChatListOptions,
  ChatListUpdate,
  ChatsApi,
  ChatSummary,
} from "@grasp-os/shared/chat";
import { internalErrors } from "@grasp-os/shared/errors";
import type { Identity } from "@grasp-os/shared/rpc";
// @vitest-environment happy-dom
import { AppShellSidebar } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { AppShellNav } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01-sidebar";
import { SidebarProvider, useSidebar } from "@grasp-os/ui/components/sidebar";
import { Toaster } from "@grasp-os/ui/components/toast";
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
import type { AnyRouter } from "@tanstack/react-router";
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

import { forgetActiveChats, setActiveChat } from "../active-chat.ts";
import { closeChat, openChat } from "../chat-layout.ts";
import { GlobalChatProvider } from "../global-chat.tsx";
import { useRecentChats } from "./sidebar-chats.tsx";

// The sidebar's recent chats on a phone, where the sidebar is a sheet over
// the page: a chat is a link to its own page, which the frame's sheet
// closes for as it navigates; Show all navigates nowhere, so the sheet
// closes itself first, or it would stay over what opened and keep focus.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const chat: ChatSummary = {
  id: "chat-1",
  title: "Travel costs",
  createdAt: "2026-11-17T09:00:00.000Z",
  lastAt: "2026-11-17T09:00:00.000Z",
  running: false,
  waiting: false,
  unread: false,
  make: null,
  madeAgentId: null,
  archived: false,
  about: null,
  planMode: false,
};

/** The sidebar with the recent chats, and the phone's sheet: whether it is open, and a way to open it. */
const Frame = () => {
  const { openMobile, setOpenMobile } = useSidebar();
  const chats = useRecentChats("user-1");
  return (
    <>
      <output>{openMobile ? "sheet open" : "sheet closed"}</output>
      <button
        onClick={() => {
          setOpenMobile(true);
        }}
        type="button"
      >
        Open the sheet
      </button>
      <AppShellSidebar>
        <AppShellNav
          aria-label="Main"
          groups={[{ id: "chats", rows: chats.rows, more: chats.more }]}
        />
      </AppShellSidebar>
    </>
  );
};

/**
 * Core's list of the person's chats as a test pushes it (`watchList`): its
 * first page, `chats`, as the sidebar subscribes, then whatever `push` sends.
 * Nothing else of the list is there to read: the sidebar only follows it.
 */
const listOf = (chats: ChatSummary[], archived = 0) => {
  let page: ((update: ChatListUpdate) => void) | undefined;
  return {
    watchList: async (onUpdate: (update: ChatListUpdate) => void) => {
      page = onUpdate;
      onUpdate({ kind: "first", chats, archived, searchComplete: true });
      return await Promise.resolve({
        release: async () => {
          await Promise.resolve();
        },
        [Symbol.dispose]: () => {
          page = undefined;
        },
      });
    },
    /** Core pushes that these chats changed, as core answers a call. */
    pushNow: (...changed: ChatSummary[]) => {
      page?.({
        kind: "changed",
        chats: changed,
        removed: [],
        archived: 0,
        searchComplete: true,
      });
    },
    /** Core sends its first page again, as after a dropped connection. */
    again: async () => {
      await act(async () => {
        page?.({ kind: "first", chats, archived, searchComplete: true });
        await Promise.resolve();
      });
    },
    /** Core pushes that these chats changed. */
    push: async (...changed: ChatSummary[]) => {
      await act(async () => {
        page?.({
          kind: "changed",
          chats: changed,
          removed: [],
          archived: 0,
          searchComplete: true,
        });
        await Promise.resolve();
      });
    },
    /** Core pushes that these chats left the list. */
    drop: async (...removed: string[]) => {
      await act(async () => {
        page?.({
          kind: "changed",
          chats: [],
          removed,
          archived: 1,
          searchComplete: true,
        });
        await Promise.resolve();
      });
    },
  };
};

const shown = async (chats: ChatSummary[] = [chat], archived = 0) => {
  const session = { chats: { watchList: listOf(chats, archived).watchList } };
  const core = {
    withSession: async <T,>(
      read: (reached: typeof session) => Promise<T>
    ): Promise<T> => await read(session),
  };
  const rootRoute = createRootRoute({ component: Frame });
  const router: AnyRouter = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: "/" }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <SidebarProvider>
          <RouterProvider router={router} />
        </SidebarProvider>
      </I18nProvider>
    );
    await router.load();
  });
};

const sheet = (): string => document.querySelector("output")?.textContent ?? "";

const button = (name: string): HTMLButtonElement => {
  const found = [...document.querySelectorAll("button")].find(
    (each) => each.textContent.trim() === name
  );
  if (found === undefined) {
    throw new Error(`No button "${name}"`);
  }
  return found;
};

const press = (name: string) => {
  act(() => {
    button(name).click();
  });
};

/** The test window's own media queries, to put back. */
const ownMedia = window.matchMedia.bind(window);

/** A phone's window, where the sidebar is a sheet: every width query under it holds. */
const phoneWide = (phone: boolean) => {
  Reflect.set(
    window,
    "matchMedia",
    phone
      ? (query: string) => ({
          matches: query.includes("width <"),
          media: query,
          onchange: null,
          addEventListener: () => {
            // Nothing changes during a test.
          },
          removeEventListener: () => {
            // Nothing to stop.
          },
          dispatchEvent: () => false,
        })
      : ownMedia
  );
};

describe("the sidebar's recent chats on a phone", () => {
  afterEach(() => {
    phoneWide(false);
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("links each chat to its own page, which the frame's sheet closes for", async () => {
    await shown();
    await vi.waitFor(() => {
      expect(
        [...document.querySelectorAll("a")].find(
          (each) => each.textContent.trim() === chat.title
        )
      ).toBeDefined();
    });
    const link = [...document.querySelectorAll("a")].find(
      (each) => each.textContent.trim() === chat.title
    );
    expect(link?.getAttribute("href")).toBe(`/chats/${chat.id}`);
  });

  it("hides Show all when there are five or fewer chats and no more pages", async () => {
    await shown([chat]);
    await vi.waitFor(() => {
      const link = [...document.querySelectorAll("a")].find(
        (each) => each.textContent.trim() === chat.title
      );
      expect(link?.getAttribute("href")).toBe(`/chats/${chat.id}`);
    });
    const showAll = [...document.querySelectorAll("button")].find(
      (each) => each.textContent.trim() === "Show all"
    );
    expect(showAll).toBeUndefined();
  });

  it("keeps the way to archived chats when the recent list fits", async () => {
    await shown([chat], 1);
    await vi.waitFor(() => {
      expect(button("Show all")).toBeDefined();
    });
  });

  it("closes the sheet when Show all opens from it", async () => {
    // A phone's window, where the sidebar is a sheet.
    phoneWide(true);
    const six = Array.from({ length: 6 }, (_, at) => ({
      ...chat,
      id: `chat-${at + 1}`,
      title: `Chat ${at + 1}`,
    }));
    await shown(six);
    press("Open the sheet");
    expect(sheet()).toBe("sheet open");
    await vi.waitFor(() => {
      expect(button("Show all")).toBeDefined();
    });
    press("Show all");
    expect(sheet()).toBe("sheet closed");
  });
});

// Renaming a chat from its row, as the reference's rows do: a field laid
// over the row where its name stood, which hides it. At every step the row
// shows one text of the name: its own words at rest, the field while it is
// renamed (the link under it is inert, out of reach). A refused rename
// leaves the old name and says so; a late answer never shows over a newer
// one.

/** A chat of the person's, by its ID and title. */
const chatNamed = (
  id: string,
  title: string,
  running = false
): ChatSummary => ({
  ...chat,
  id,
  title,
  running,
});

/** Whether the tab is shown, as the page reads it. */
const setShown = (visible: boolean) => {
  Object.defineProperty(document, "visibilityState", {
    configurable: true,
    get: () => (visible ? "visible" : "hidden"),
  });
  document.dispatchEvent(new Event("visibilitychange"));
};

/** How many unread dots the sidebar shows. */
const dots = () =>
  document.querySelectorAll("[data-slot=sidebar-row-unread]").length;

/** The sidebar with the recent chats alone, and the toasts. */
const RenameFrame = () => {
  const chats = useRecentChats("user-1");
  return (
    <>
      <AppShellSidebar>
        <AppShellNav
          aria-label="Main"
          groups={[{ id: "chats", rows: chats.rows, more: chats.more }]}
        />
      </AppShellSidebar>
      <Toaster />
    </>
  );
};

/** Shows the recent chats against a core whose list and rename the test answers. */
const shownWith = async ({
  chats,
  rename = async () => {
    await Promise.resolve();
  },
  older = [],
  summary = async () => await Promise.withResolvers<never>().promise,
}: {
  chats: ChatSummary[];
  rename?: (
    chatId: string,
    title: string,
    list: ReturnType<typeof listOf>
  ) => Promise<void>;
  /** The page after the first (`chats`), as core reads it. */
  older?: ChatSummary[];
  /** One chat, as core reads it on its own. */
  summary?: ChatsApi["summary"];
}) => {
  const list = listOf(chats);
  const renamed = vi.fn<(chatId: string, title: string) => Promise<void>>(
    async (chatId: string, title: string) => {
      await rename(chatId, title, list);
    }
  );
  const asked: string[] = [];
  const session = {
    chats: {
      watchList: list.watchList,
      rename: renamed,
      summary,
      list: async (options: ChatListOptions = {}) => {
        asked.push(options.before?.id ?? "start");
        return await Promise.resolve(older);
      },
    },
  };
  const core = {
    withSession: async <T,>(
      action: (reached: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const rootRoute = createRootRoute({ component: RenameFrame });
  const router: AnyRouter = createRouter({
    routeTree: rootRoute.addChildren([
      createRoute({ getParentRoute: () => rootRoute, path: "/" }),
      createRoute({ getParentRoute: () => rootRoute, path: "/chats/$chatId" }),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <SidebarProvider>
          <RouterProvider router={router} />
        </SidebarProvider>
      </I18nProvider>
    );
    await router.load();
  });
  return {
    router,
    renamed,
    push: list.push,
    drop: list.drop,
    again: list.again,
    asked,
  };
};

/** The chats' links, in the order the sidebar lists them. */
const order = () =>
  [...document.querySelectorAll<HTMLElement>("a[href^='/chats/']")].map(
    (link) => link.getAttribute("href")
  );

/** The chat's row: the item that holds its link. */
const itemOf = (chatId: string): HTMLElement => {
  const link = document.querySelector<HTMLElement>(
    `a[href="/chats/${chatId}"]`
  );
  const item = link?.closest<HTMLElement>("li");
  if (link === null || item === null || item === undefined) {
    throw new Error(`No row for ${chatId}`);
  }
  return item;
};

const linkIn = (item: HTMLElement): HTMLElement => {
  const link = item.querySelector<HTMLElement>("a");
  if (link === null) {
    throw new Error("No link in the row");
  }
  return link;
};

const fieldIn = (item: HTMLElement): HTMLInputElement | null =>
  item.querySelector<HTMLInputElement>("input[data-row-rename]");

/** What the page's live regions have said: UI SDK's pair, which Damsko's `announce` speaks through. */
const said = (): string[] =>
  [...document.querySelectorAll("[data-ui-sdk-announcer]")].map((region) =>
    region.textContent.trim()
  );

/** What the row says to a screen reader alone, never shown: its rename hint. */
const unseen = new Set(["Double-click or press F2 to rename"]);

/**
 * Every text the row shows: elements with words of their own, and the
 * rename field, less what is out of reach (inside an inert link) or for a
 * screen reader alone.
 */
const shownNames = (item: HTMLElement): string[] => {
  const visible = [...item.querySelectorAll<HTMLElement>("*")]
    .filter((element) => element.closest("[inert]") === null)
    .filter((element) =>
      [...element.childNodes].some(
        (node) =>
          node.nodeType === Node.TEXT_NODE &&
          (node.textContent ?? "").trim() !== ""
      )
    )
    .map((element) => element.textContent.trim())
    .filter((text) => !unseen.has(text));
  const field = fieldIn(item);
  return field === null ? visible : [...visible, `field: ${field.value}`];
};

/** Renames the chat's row from its link by F2, and returns its field. */
const startRename = async (item: HTMLElement): Promise<HTMLInputElement> => {
  act(() => {
    const link = linkIn(item);
    link.focus();
    link.dispatchEvent(
      new KeyboardEvent("keydown", { key: "F2", bubbles: true })
    );
  });
  return await vi.waitFor(() => {
    const field = fieldIn(item);
    if (field === null) {
      throw new Error("No rename field yet");
    }
    return field;
  });
};

const typeInto = (field: HTMLInputElement, value: string) => {
  act(() => {
    field.value = value;
  });
};

const key = (field: HTMLInputElement, name: string) => {
  act(() => {
    field.dispatchEvent(
      new KeyboardEvent("keydown", { key: name, bubbles: true })
    );
  });
};

const leave = (field: HTMLInputElement) => {
  act(() => {
    field.blur();
  });
};

const marks = () => ({
  working: document.querySelectorAll("[data-slot=sidebar-row-working]").length,
  dot: document.querySelectorAll("[data-slot=sidebar-row-unread]").length,
  said: linkIn(itemOf("chat-1")).textContent.includes("Unread"),
});

/**
 * What stands at the end of chat `chatId`'s row: which mark, and whether
 * the row is said to wait for its person.
 */
const endOf = (chatId: string) => {
  const item = itemOf(chatId);
  const mark = (slot: string) =>
    item.querySelector(`[data-slot=sidebar-row-${slot}]`) !== null;
  return {
    working: mark("working"),
    dot: mark("unread"),
    waits: mark("status"),
    // The one head its mark is, in the mark's place.
    heads: item.querySelectorAll(
      "[data-slot^=sidebar-row-] [data-soul=stephen]"
    ).length,
    said: linkIn(item).textContent.includes("Waiting for you"),
  };
};

// The row's words in the bold weight (the sidebar row's `unread`).
const bold = (chatId: string) =>
  linkIn(itemOf(chatId)).dataset.unread === "true";

describe("renaming a recent chat from its row", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("shows one text at every step of a rename by Enter, and focus comes back to the row", async () => {
    const { renamed } = await shownWith({
      chats: [chatNamed("chat-1", "Travel costs")],
      // Core keeps it, and pushes the chat renamed.
      rename: async (_id, next, list) => {
        list.pushNow(chatNamed("chat-1", next));
        await Promise.resolve();
      },
    });
    const item = await vi.waitFor(() => itemOf("chat-1"));
    const atRest = shownNames(item);
    const field = await startRename(item);
    const renaming = shownNames(item);
    const inert = linkIn(item).hasAttribute("inert");
    typeInto(field, "  Board report  ");
    key(field, "Enter");
    await vi.waitFor(() => {
      expect(shownNames(itemOf("chat-1"))).toStrictEqual(["Board report"]);
    });
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(linkIn(itemOf("chat-1")));
    });
    // Once core kept it, a screen reader hears the new name.
    await vi.waitFor(() => {
      expect(said()).toContain("Renamed to Board report");
    });
    expect({
      atRest,
      renaming,
      inert,
      calls: renamed.mock.calls,
    }).toStrictEqual({
      atRest: ["Travel costs"],
      renaming: ["field: Travel costs"],
      inert: true,
      calls: [["chat-1", "Board report"]],
    });
  });

  it("keeps the name, as one text, when the field is left with the name unchanged", async () => {
    const { renamed } = await shownWith({
      chats: [chatNamed("chat-1", "Travel costs")],
    });
    const item = await vi.waitFor(() => itemOf("chat-1"));
    const field = await startRename(item);
    leave(field);
    await vi.waitFor(() => {
      expect(fieldIn(item)).toBeNull();
    });
    expect({
      shown: shownNames(item),
      inert: linkIn(item).hasAttribute("inert"),
      calls: renamed.mock.calls.length,
    }).toStrictEqual({ shown: ["Travel costs"], inert: false, calls: 0 });
  });

  it("keeps the name on Escape and on an empty name, and focus comes back after Escape", async () => {
    const { renamed } = await shownWith({
      chats: [chatNamed("chat-1", "Travel costs")],
    });
    const item = await vi.waitFor(() => itemOf("chat-1"));
    const escaped = await startRename(item);
    typeInto(escaped, "Something else");
    key(escaped, "Escape");
    await vi.waitFor(() => {
      expect(document.activeElement).toBe(linkIn(item));
    });
    const afterEscape = shownNames(item);
    const emptied = await startRename(item);
    typeInto(emptied, "   ");
    key(emptied, "Enter");
    await vi.waitFor(() => {
      expect(fieldIn(item)).toBeNull();
    });
    expect({
      afterEscape,
      afterEmpty: shownNames(item),
      calls: renamed.mock.calls.length,
    }).toStrictEqual({
      afterEscape: ["Travel costs"],
      afterEmpty: ["Travel costs"],
      calls: 0,
    });
  });

  it("brings the old name back, and says so, when core refuses the rename", async () => {
    await shownWith({
      chats: [chatNamed("chat-1", "Travel costs")],
      rename: async () => {
        await Promise.reject(new Error("refused"));
      },
    });
    const item = await vi.waitFor(() => itemOf("chat-1"));
    const field = await startRename(item);
    typeInto(field, "Board report");
    key(field, "Enter");
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "The chat couldn't be renamed. Try again."
      );
    });
    expect({
      shown: shownNames(itemOf("chat-1")),
      said: said().filter((words) => words.startsWith("Renamed")),
    }).toStrictEqual({ shown: ["Travel costs"], said: [] });
  });

  it("shows a rename made elsewhere as core pushes it, the row staying where it is", async () => {
    const { push } = await shownWith({
      chats: [chatNamed("chat-1", "Travel costs")],
    });
    await vi.waitFor(() => itemOf("chat-1"));
    await push(chatNamed("chat-1", "Renamed elsewhere"));
    expect(shownNames(itemOf("chat-1"))).toStrictEqual(["Renamed elsewhere"]);
  });

  it("shows the Working mark while the chat's agent answers, and no more once the answer ends", async () => {
    const { push } = await shownWith({
      chats: [chatNamed("chat-1", "Month-end", true)],
    });
    await vi.waitFor(() => {
      expect(
        document.querySelectorAll("[data-slot=sidebar-row-working]")
      ).toHaveLength(1);
    });
    await push(chatNamed("chat-1", "Month-end", false));
    expect(
      document.querySelectorAll("[data-slot=sidebar-row-working]")
    ).toHaveLength(0);
  });

  it("marks a chat that waits on its person's OK where the Working mark stands, said as Waiting for you, beside a chat at work with the Working mark; the mark gives way to the Working mark once the change is decided, then to the dot once it answered", async () => {
    const { push } = await shownWith({
      chats: [
        { ...chatNamed("chat-1", "Month-end"), waiting: true },
        chatNamed("chat-2", "Board pack", true),
      ],
    });
    const quiet = {
      working: false,
      dot: false,
      waits: false,
      heads: 1,
      said: false,
    };
    await vi.waitFor(() => {
      expect({
        waiting: endOf("chat-1"),
        working: endOf("chat-2"),
      }).toStrictEqual({
        waiting: { ...quiet, waits: true, said: true },
        working: { ...quiet, working: true },
      });
    });
    // No words drawn at its end, so the title keeps its room: the name is
    // said once, for a screen reader alone.
    const words = linkIn(itemOf("chat-1")).textContent;

    // Approved: the same turn goes on. The Working mark first, should a
    // list say both, as in every list of chats.
    await push({ ...chatNamed("chat-1", "Month-end", true), waiting: true });
    const goesOn = endOf("chat-1");
    await push({ ...chatNamed("chat-1", "Month-end"), unread: true });

    expect({ words, goesOn, answered: endOf("chat-1") }).toStrictEqual({
      words: "Month-endWaiting for you",
      goesOn: { ...quiet, working: true },
      answered: { ...quiet, dot: true },
    });
  });

  it("shows a dot said as Unread once an answer the person hasn't seen ends, never while it works nor on the chat open in front of them", async () => {
    const { router, push } = await shownWith({
      chats: [{ ...chatNamed("chat-1", "Month-end"), running: true }],
    });
    await vi.waitFor(() => {
      expect(marks()).toStrictEqual({ working: 1, dot: 0, said: false });
    });

    // Done in the background, with the tab hidden: the dot at once.
    act(() => {
      setShown(false);
    });
    await push({ ...chatNamed("chat-1", "Month-end"), unread: true });
    act(() => {
      setShown(true);
    });
    expect(marks()).toStrictEqual({ working: 0, dot: 1, said: true });

    // Opened: no dot on the chat in front of them.
    await act(async () => {
      await router.navigate({
        to: "/chats/$chatId",
        params: { chatId: "chat-1" },
      });
    });
    await vi.waitFor(() => {
      expect(marks()).toStrictEqual({ working: 0, dot: 0, said: false });
    });
  });

  it("draws an unread chat's title in the bold weight while its dot shows, and goes back to the regular weight once it is read or works again", async () => {
    const { push } = await shownWith({
      chats: [
        { ...chatNamed("chat-1", "Month-end"), unread: true },
        chatNamed("chat-2", "Travel costs"),
      ],
    });
    await vi.waitFor(() => {
      expect({ unread: bold("chat-1"), read: bold("chat-2") }).toStrictEqual({
        unread: true,
        read: false,
      });
    });

    const row = itemOf("chat-1");
    const mark = (state: "working" | "unread") =>
      row.querySelector(`[data-slot=sidebar-row-${state}] [data-soul=stephen]`);
    const head = mark("unread");
    expect(head).not.toBeNull();

    // Asked in again: the Working mark takes the dot's place, and the title
    // its regular weight.
    await push({ ...chatNamed("chat-1", "Month-end", true), unread: true });
    expect(bold("chat-1")).toBeFalsy();
    expect(mark("working")).toBe(head);

    await push({ ...chatNamed("chat-1", "Month-end"), unread: true });
    expect(mark("unread")).toBe(head);

    // Read: no dot, nor the bold weight.
    await push(chatNamed("chat-1", "Month-end"));
    expect(bold("chat-1")).toBeFalsy();
  });

  it("shows no dot on the chat open beside the page, and shows it again once that chat is closed to its bar", async () => {
    const chats = {
      watchList: listOf([{ ...chatNamed("chat-1", "Month-end"), unread: true }])
        .watchList,
      offered: async () =>
        await Promise.resolve({ models: ["openai/gpt-5"], efforts: {} }),
      agents: async () => await Promise.resolve([]),
      summary: async () =>
        await Promise.resolve(chatNamed("chat-1", "Month-end")),
      worked: async () => await Promise.resolve([]),
      watch: async () => await Promise.withResolvers<never>().promise,
      markRead: async () => await Promise.withResolvers<never>().promise,
    };
    const core = {
      withSession: async <T,>(
        action: (reached: { chats: typeof chats }) => Promise<T>
      ): Promise<T> => await action({ chats }),
    };
    const identity: Identity = {
      userId: "user-1",
      email: "user-1@acme.test",
      name: "user-1",
      role: "builder",
      teams: [],
      staff: false,
      expiresAt: "2026-11-01T09:00:00.000Z",
    };
    const rootRoute = createRootRoute({ component: Outlet });
    const shell = createRoute({
      getParentRoute: () => rootRoute,
      id: "_shell",
      beforeLoad: () => ({ identity }),
      component: () => (
        <GlobalChatProvider>
          <RenameFrame />
        </GlobalChatProvider>
      ),
    });
    const router: AnyRouter = createRouter({
      routeTree: rootRoute.addChildren([
        shell.addChildren([
          createRoute({ getParentRoute: () => shell, path: "/apps" }),
        ]),
      ]),
      history: createMemoryHistory({ initialEntries: ["/apps"] }),
      context: { core },
    });
    setActiveChat("chat-1", "chat");
    openChat("floating");
    const host = document.createElement("div");
    document.body.append(host);
    await act(async () => {
      root = createRoot(host);
      root.render(
        <I18nProvider i18n={i18n}>
          <SidebarProvider>
            <RouterProvider router={router} />
          </SidebarProvider>
        </I18nProvider>
      );
      await router.load();
    });
    await vi.waitFor(() => {
      expect(linkIn(itemOf("chat-1"))).toBeDefined();
    });
    const beside = dots();

    act(() => {
      closeChat();
    });
    await vi.waitFor(() => {
      expect(dots()).toBe(1);
    });
    act(() => {
      forgetActiveChats();
    });
    expect(beside).toBe(0);
  });

  it("moves a chat asked in, here or on another device, to the top as core pushes it, and drops one deleted or archived", async () => {
    const { push, drop } = await shownWith({
      chats: [
        { ...chatNamed("chat-2", "Newer"), lastAt: "2026-11-17T10:00:00.000Z" },
        chatNamed("chat-1", "Older"),
      ],
    });
    await vi.waitFor(() => {
      expect(order()).toStrictEqual(["/chats/chat-2", "/chats/chat-1"]);
    });
    await push({
      ...chatNamed("chat-1", "Older", true),
      lastAt: "2026-11-17T11:00:00.000Z",
    });
    const asked = order();
    await drop("chat-2");
    expect({ asked, dropped: order() }).toStrictEqual({
      asked: ["/chats/chat-1", "/chats/chat-2"],
      dropped: ["/chats/chat-1"],
    });
  });

  it("orders only the signed-in person's chats by their pins and forgets a pin when core removes the chat", async () => {
    const pinKey = "grasp.chat.pins:user-1";
    const other = "grasp.chat.pins:user-2";
    localStorage.setItem(other, JSON.stringify(["chat-2"]));
    try {
      const { drop } = await shownWith({
        chats: [
          chat,
          {
            ...chat,
            id: "chat-2",
            title: "Budget",
            lastAt: "2026-11-16T09:00:00.000Z",
          },
        ],
      });
      await vi.waitFor(() => {
        expect(order()).toStrictEqual(["/chats/chat-1", "/chats/chat-2"]);
      });
      act(() => {
        itemOf("chat-2")
          .querySelector<HTMLButtonElement>('[aria-label="Pin chat"]')
          ?.click();
      });
      expect(order()).toStrictEqual(["/chats/chat-2", "/chats/chat-1"]);
      await drop("chat-2");
      expect({
        mine: localStorage.getItem(pinKey),
        theirs: localStorage.getItem(other),
      }).toStrictEqual({
        mine: "[]",
        theirs: JSON.stringify(["chat-2"]),
      });
    } finally {
      localStorage.removeItem(pinKey);
      localStorage.removeItem(other);
    }
  });

  it("keeps a pinned chat past the first page on top, as core has it, and forgets the pin of one core has no more", async () => {
    const pinKey = "grasp.chat.pins:user-1";
    localStorage.setItem(pinKey, JSON.stringify(["old", "deleted"]));
    // The jitter of the pause before another try: a tenth of a second.
    const jitter = vi.spyOn(Math, "random").mockReturnValue(0.1);
    onTestFinished(() => {
      jitter.mockRestore();
      localStorage.removeItem(pinKey);
    });
    const first = Array.from({ length: chatListPage }, (_, at) => ({
      ...chatNamed(`chat-${String(at).padStart(2, "0")}`, `Chat ${at}`),
      lastAt: new Date(Date.UTC(2026, 10, 17, 9) - at * 60_000).toISOString(),
    }));
    const old = {
      ...chatNamed("old", "Yearly plan"),
      lastAt: "2026-10-01T09:00:00.000Z",
    };
    let read = old;
    // The first read finds core out of reach, and so does the first after the drop.
    let failing = 1;
    const { push, drop, again } = await shownWith({
      chats: first,
      summary: async (chatId) => {
        await Promise.resolve();
        if (chatId === "old" && failing > 0) {
          failing -= 1;
          throw internalErrors.create("internal.unexpected");
        }
        if (chatId !== "old") {
          throw agentErrors.create("agent.chat_not_found");
        }
        return read;
      },
    });
    await vi.waitFor(() => {
      expect(order()).toStrictEqual([
        "/chats/old",
        ...first.slice(0, 4).map(({ id }) => `/chats/${id}`),
      ]);
    });
    const pins = localStorage.getItem(pinKey);

    // Renamed on another device.
    await push({ ...old, title: "Plan for 2027" });
    const renamed = linkIn(itemOf("old")).textContent;
    // Renamed once more while the connection was gone: it stays, and is read again.
    failing = 1;
    read = { ...old, title: "Plan for 2028" };
    await again();
    const kept = linkIn(itemOf("old")).textContent;
    await vi.waitFor(() => {
      expect(linkIn(itemOf("old")).textContent).toBe("Plan for 2028");
    });
    await drop("old");

    expect({ pins, renamed, kept, first: order()[0] }).toStrictEqual({
      pins: JSON.stringify(["old"]),
      renamed: "Plan for 2027",
      kept: "Plan for 2027",
      first: "/chats/chat-00",
    });
  });

  it("keeps a name core pushed while a pinned chat was still being read, and forgets the pin of an archived one", async () => {
    const pinKey = "grasp.chat.pins:user-1";
    localStorage.setItem(pinKey, JSON.stringify(["old", "archived"]));
    onTestFinished(() => {
      localStorage.removeItem(pinKey);
    });
    const first = Array.from({ length: chatListPage }, (_, at) => ({
      ...chatNamed(`chat-${String(at).padStart(2, "0")}`, `Chat ${at}`),
      lastAt: new Date(Date.UTC(2026, 10, 17, 9) - at * 60_000).toISOString(),
    }));
    const old = {
      ...chatNamed("old", "Yearly plan"),
      lastAt: "2026-10-01T09:00:00.000Z",
    };
    const reading = Promise.withResolvers<ChatSummary>();
    const { push } = await shownWith({
      chats: first,
      summary: async (chatId) =>
        chatId === "old"
          ? await reading.promise
          : await Promise.resolve({ ...old, id: chatId, archived: true }),
    });
    await push({ ...old, title: "Plan for 2027" });
    await act(async () => {
      reading.resolve(old);
      await reading.promise;
    });

    expect({
      name: linkIn(itemOf("old")).textContent,
      second: order()[1],
      pins: localStorage.getItem(pinKey),
    }).toStrictEqual({
      name: "Plan for 2027",
      second: "/chats/chat-00",
      pins: JSON.stringify(["old"]),
    });
  });

  it("stops trying to read a pinned chat again once it is unpinned", async () => {
    const pinKey = "grasp.chat.pins:user-1";
    localStorage.setItem(pinKey, JSON.stringify(["old"]));
    onTestFinished(() => {
      vi.useRealTimers();
      localStorage.removeItem(pinKey);
    });
    const first = Array.from({ length: chatListPage }, (_, at) => ({
      ...chatNamed(`chat-${String(at).padStart(2, "0")}`, `Chat ${at}`),
      lastAt: new Date(Date.UTC(2026, 10, 17, 9) - at * 60_000).toISOString(),
    }));
    const old = {
      ...chatNamed("old", "Yearly plan"),
      lastAt: "2026-10-01T09:00:00.000Z",
    };
    let reads = 0;
    const { again } = await shownWith({
      chats: first,
      summary: async () => {
        await Promise.resolve();
        reads += 1;
        if (reads > 1) {
          throw internalErrors.create("internal.unexpected");
        }
        return old;
      },
    });
    await vi.waitFor(() => {
      expect(order()[0]).toBe("/chats/old");
    });
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    // After a drop it is read again, and core doesn't answer.
    await again();
    const whilePinned = reads;
    act(() => {
      itemOf("old")
        .querySelector<HTMLButtonElement>('[aria-label="Unpin chat"]')
        ?.click();
    });
    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });

    expect({ whilePinned, after: reads }).toStrictEqual({
      whilePinned: 2,
      after: 2,
    });
  });

  it("lists five still once most of the first page was archived or deleted: the next page read, once", async () => {
    const first = Array.from({ length: chatListPage }, (_, at) => ({
      ...chatNamed(`chat-${String(at).padStart(2, "0")}`, `Chat ${at}`),
      lastAt: new Date(Date.UTC(2026, 10, 17, 9) - at * 60_000).toISOString(),
    }));
    const older = Array.from({ length: 10 }, (_, at) => ({
      ...chatNamed(`older-${at}`, `Older ${at}`),
      lastAt: new Date(Date.UTC(2026, 10, 16, 9) - at * 60_000).toISOString(),
    }));
    const { drop, asked } = await shownWith({ chats: first, older });
    await vi.waitFor(() => {
      expect(order()).toHaveLength(5);
    });

    await drop(...first.slice(0, chatListPage - 3).map(({ id }) => id));

    await vi.waitFor(() => {
      expect(order()).toStrictEqual([
        ...first.slice(chatListPage - 3).map(({ id }) => `/chats/${id}`),
        ...older.slice(0, 2).map(({ id }) => `/chats/${id}`),
      ]);
    });
    expect(asked).toStrictEqual([first.at(-1)?.id]);
  });
});

// A chat's title too long for its row: softened where it is cut, never an
// ellipsis; pointed at, it pans to its end at a reading pace and stops
// there, the softening following it; left, it glides back. With reduced
// motion it stays at rest. The page lays nothing out here, so the title's
// length is given.

/** The row's name, given as running `over` pixels past its box. */
const longName = (item: HTMLElement, over: number): HTMLElement => {
  const name = item.querySelector<HTMLElement>("[data-row-name]");
  if (name === null) {
    throw new Error("No name in the row");
  }
  Object.defineProperty(name, "clientWidth", {
    configurable: true,
    value: 200,
  });
  Object.defineProperty(name, "scrollWidth", {
    configurable: true,
    value: 200 + over,
  });
  return name;
};

const pointer = (item: HTMLElement, type: "pointerenter" | "pointerleave") => {
  act(() => {
    item.dispatchEvent(new PointerEvent(type, { pointerType: "mouse" }));
  });
};

const wait = (ms: number) => {
  act(() => {
    vi.advanceTimersByTime(ms);
  });
};

/** Where the name stands: its fade and how far along it is. */
const standing = (name: HTMLElement) => ({
  fade: name.dataset.fade,
  along: Math.round(name.scrollLeft),
});

/** A window whose person asks for reduced motion. */
const reducedMotion = (reduce: boolean) => {
  Reflect.set(
    window,
    "matchMedia",
    reduce
      ? (query: string) => ({
          matches: query.includes("prefers-reduced-motion"),
          media: query,
          onchange: null,
          addEventListener: () => {
            // Nothing changes during a test.
          },
          removeEventListener: () => {
            // Nothing to stop.
          },
          dispatchEvent: () => false,
        })
      : ownMedia
  );
};

describe("a recent chat's long title", () => {
  afterEach(() => {
    vi.useRealTimers();
    reducedMotion(false);
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
  });

  it("pans to its end while its row is pointed at, softened where it runs on, and glides back on leaving", async () => {
    await shownWith({
      chats: [chatNamed("chat-1", "Quarterly travel costs of the team")],
    });
    const item = await vi.waitFor(() => itemOf("chat-1"));
    const name = longName(item, 60);
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "performance",
      ],
    });
    pointer(item, "pointerenter");
    const atRest = standing(name);
    // A pass over the row moves nothing yet.
    wait(100);
    const passing = standing(name);
    wait(700);
    const midway = standing(name);
    wait(2500);
    const atEnd = standing(name);
    pointer(item, "pointerleave");
    wait(400);
    expect({
      atRest,
      passing,
      midwayFade: midway.fade,
      midwayAlong: midway.along > 0 && midway.along < 60,
      atEnd,
      back: standing(name),
    }).toStrictEqual({
      atRest: { fade: "end", along: 0 },
      passing: { fade: "end", along: 0 },
      midwayFade: "both",
      midwayAlong: true,
      atEnd: { fade: "start", along: 60 },
      back: { fade: "end", along: 0 },
    });
  });

  it("stays at rest under reduced motion, softened at its end", async () => {
    reducedMotion(true);
    await shownWith({
      chats: [chatNamed("chat-1", "Quarterly travel costs of the team")],
    });
    const item = await vi.waitFor(() => itemOf("chat-1"));
    const name = longName(item, 60);
    vi.useFakeTimers({
      toFake: [
        "setTimeout",
        "clearTimeout",
        "requestAnimationFrame",
        "cancelAnimationFrame",
        "performance",
      ],
    });
    pointer(item, "pointerenter");
    wait(3000);
    expect(standing(name)).toStrictEqual({ fade: "end", along: 0 });
  });
});
