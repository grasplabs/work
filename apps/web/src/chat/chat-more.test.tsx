// @vitest-environment happy-dom

import type { ChatSummary, ChatUpdate } from "@grasp-os/shared/chat";
import { Toaster } from "@grasp-os/ui/components/toast";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
  useSearch,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { PanelTitle } from "../frame/panels/head.tsx";
import { activeChat, forgetActiveChats, setActiveChat } from "./active-chat.ts";
import { ChatMoreMenu, useRenameChat } from "./chat-more.tsx";

// The open chat's name at the head of its panel and its menu, against
// core's chats as the page reaches them over RPC, faked: the menu copies
// the chat as the thread shows it and deletes it only once the person
// confirms, leaving it for a new chat; the name renames it where it stands.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// What writes a chat as Markdown, which the menu loads the first time it is
// asked for: fetched while this file loads, before any hook or test runs, so
// none of the time one is given goes to it, however busy the machine is.
await import("./chat-markdown.ts");

const question = "How long is leave?";
const answer = "Twenty-five days a year.";

const leave: ChatSummary = {
  id: "chat-1",
  title: "Leave",
  createdAt: "2026-10-20T08:00:00.000Z",
  lastAt: "2026-10-20T08:00:00.000Z",
  running: false,
  waiting: false,
  unread: false,
  make: null,
  madeAgentId: null,
  archived: false,
  about: null,
  planMode: false,
};

/** The chat as core's watch first answers it: a question and its answer. */
const firstUpdate: ChatUpdate = {
  messages: [
    { id: 1, role: "user", text: question, at: "2026-10-20T08:00:00.000Z" },
    {
      id: 2,
      role: "assistant",
      text: answer,
      code: [],
      tools: [],
      end: "done",
      at: "2026-10-20T08:00:05.000Z",
    },
  ],
  partial: null,
  running: false,
  stopped: null,
  cutOff: false,
  checking: false,
  waiting: null,
  worked: [],
};

let root: Root | undefined;
let copied: string[] = [];

/** Lets every pending promise and render settle. */
const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(() => {
      resolve(true);
    }, 0);
    await promise;
  });
};

/** The chat's name, renamed where it stands, as the chat panel's head draws it. */
const Title = ({ of }: { of: ChatSummary }) => {
  const { onRename: handleRename, maxLength, errorText } = useRenameChat(of.id);
  return (
    <PanelTitle
      onRename={handleRename}
      renameErrorText={errorText}
      renameMaxLength={maxLength}
    >
      {of.title}
    </PanelTitle>
  );
};

/** A later turn of the chat, its newest page when it is `paged`. */
const later: ChatUpdate["messages"] = [
  {
    id: 3,
    role: "user",
    text: "And next year?",
    at: "2026-10-20T09:00:00.000Z",
  },
  {
    id: 4,
    role: "assistant",
    text: "Twenty-five days.",
    code: [],
    tools: [],
    end: "done",
    at: "2026-10-20T09:00:05.000Z",
  },
];

/**
 * The menu over the chat the address names (`?chat=`), `chat` first and
 * `others` to go to, against a core that records its writes; with `slow`,
 * core answers the chat's watch only once `answer` is called; `paged`, its
 * watch sends only its later turn, the first one a page older.
 */
const opened = async (
  chat: ChatSummary,
  {
    others = [],
    slow = false,
    rename = async () => {
      await Promise.resolve();
    },
    paged = false,
    historyFails = false,
  }: {
    others?: ChatSummary[];
    slow?: boolean;
    /** How core answers a rename, before it is written down. */
    rename?: () => Promise<void>;
    paged?: boolean;
    /** Whether reading an earlier page fails. */
    historyFails?: boolean;
  } = {}
) => {
  const writes: string[] = [];
  const answered = Promise.withResolvers<boolean>();
  if (!slow) {
    answered.resolve(true);
  }
  const chats = {
    watch: async (
      _chatId: string,
      _after: number | null,
      onUpdate: (update: ChatUpdate) => void
    ) => {
      await answered.promise;
      onUpdate(
        paged ? { ...firstUpdate, messages: later, older: true } : firstUpdate
      );
      return {
        release: async () => {
          await Promise.resolve();
        },
        [Symbol.dispose]: () => {
          // Nothing held open in the fake.
        },
      };
    },
    history: async (_chatId: string, before: number) => {
      await Promise.resolve();
      writes.push(`history ${before}`);
      if (historyFails) {
        throw new Error("Grasp can't be reached right now.");
      }
      return { messages: firstUpdate.messages, older: false };
    },
    rename: async (id: string, name: string) => {
      await rename();
      writes.push(`rename ${id} ${name}`);
    },
    remove: async (id: string) => {
      await Promise.resolve();
      writes.push(`remove ${id}`);
    },
  };
  const core = {
    withSession: async <T,>(
      action: (session: { chats: typeof chats }) => Promise<T>
    ): Promise<T> => await action({ chats }),
  };
  const all = [chat, ...others];
  const Shown = () => {
    const { chat: open } = useSearch({ strict: false });
    const shown = all.find(({ id }) => id === open) ?? chat;
    // Its own for each chat, as the chat's head keys it.
    return (
      <>
        <Title key={`title-${shown.id}`} of={shown} />
        <ChatMoreMenu
          chat={shown}
          key={`menu-${shown.id}`}
          sourceNames={new Map()}
        />
      </>
    );
  };
  const rootRoute = createRootRoute({
    component: Shown,
    validateSearch: (search: Record<string, unknown>): { chat?: string } =>
      typeof search.chat === "string" ? { chat: search.chat } : {},
  });
  const router = createRouter({
    routeTree: rootRoute,
    history: createMemoryHistory({ initialEntries: [`/?chat=${chat.id}`] }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
        <Toaster />
      </I18nProvider>
    );
    await router.load();
  });
  await settled();
  return {
    writes,
    router,
    answerWatch: async () => {
      answered.resolve(true);
      await settled();
    },
  };
};

/** The element of `role` whose text is `name`. */
const byRole = (role: string, name: string): HTMLElement => {
  const found = [
    ...document.querySelectorAll<HTMLElement>(`[role="${role}"]`),
  ].find((element) => element.textContent?.trim() === name);
  if (found === undefined) {
    throw new Error(`No ${role} named ${name}`);
  }
  return found;
};

const press = async (element: HTMLElement): Promise<void> => {
  await act(async () => {
    element.click();
    await Promise.resolve();
  });
  await settled();
};

const openMenu = async (): Promise<void> => {
  const trigger = document.querySelector<HTMLElement>(
    'button[aria-label="More for this chat"]'
  );
  if (trigger === null) {
    throw new Error("No menu for the chat");
  }
  await press(trigger);
};

/** Chooses the item `name` from the menu. */
const choose = async (name: string): Promise<void> => {
  await openMenu();
  await press(byRole("menuitem", name));
};

/** The chat's name, F2 away from renaming it. */
const titleButton = (): HTMLElement => {
  const found = document.querySelector<HTMLElement>(
    '[data-slot="app-shell-panel-title"]'
  );
  if (found === null) {
    throw new Error("No title");
  }
  return found;
};

/** Opens the rename where the name stands, as F2 on it does. */
const startRename = async (): Promise<void> => {
  await act(async () => {
    titleButton().dispatchEvent(
      new KeyboardEvent("keydown", { key: "F2", bubbles: true })
    );
    await Promise.resolve();
  });
  await settled();
};

/** The field in the name's place, while it is renamed. */
const openField = () =>
  document.querySelector<HTMLInputElement>('input[aria-label="Rename"]');

/** The field the chat's new name is typed in. */
const nameField = (): HTMLInputElement => {
  const found = openField();
  if (found === null) {
    throw new Error("No name field");
  }
  return found;
};

/** Types `text` over what `field` holds, as typing does. */
const typeInto = async (field: HTMLInputElement, text: string) => {
  await act(async () => {
    // React tracks the value it set: the element's own setter, as typing
    // goes through, is what it hears change.
    Reflect.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      "value"
    )?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};

/** Presses `key` in the field. */
const keyIn = async (key: string) => {
  const event = new KeyboardEvent("keydown", {
    key,
    bubbles: true,
    cancelable: true,
  });
  await act(async () => {
    nameField().dispatchEvent(event);
    await Promise.resolve();
  });
  await settled();
};

/** Presses the name `times` times with the pointer, as one click, then a double-click. */
const pressName = async (times: 1 | 2) => {
  const name = titleButton();
  await act(async () => {
    for (let detail = 1; detail <= times; detail += 1) {
      name.dispatchEvent(new PointerEvent("pointerdown", { bubbles: true }));
      name.dispatchEvent(new MouseEvent("click", { bubbles: true, detail }));
    }
    if (times === 2) {
      name.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    }
    await Promise.resolve();
  });
  await settled();
};

/** The dialog's button `name`. */
const dialogButton = (name: string): HTMLButtonElement => {
  const found = [
    ...document.querySelectorAll<HTMLButtonElement>(
      '[role="alertdialog"] button'
    ),
  ].find((button) => button.textContent?.trim() === name);
  if (found === undefined) {
    throw new Error(`No button ${name} in the dialog`);
  }
  return found;
};

/** The first copy is there: what writes it loads as it is asked for. */
const copiedOne = async () => {
  await vi.waitFor(() => {
    expect(copied).toHaveLength(1);
  });
};

const disabled = (name: string): string | null =>
  byRole("menuitem", name).getAttribute("aria-disabled");

describe("the open chat's menu", () => {
  afterEach(async () => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    // The tab's watch of a chat stops a moment after its last reader goes:
    // the next test follows the same chat afresh, nothing kept of it.
    await settled();
    forgetActiveChats();
    copied = [];
    setActiveChat(undefined, "chat");
    document.body.replaceChildren();
  });

  it("copies the whole chat as Markdown, its earlier pages read first", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        write: async (items: ClipboardItem[]) => {
          const blob = await items[0]?.getType("text/plain");
          copied.push((await blob?.text()) ?? "");
        },
      },
    });
    const { writes } = await opened(leave, { paged: true });
    await choose("Copy as Markdown");
    await copiedOne();
    // Read for the copy, never into the view the thread draws: a second
    // copy reads it again.
    await choose("Copy as Markdown");
    await settled();
    expect({ writes, copies: copied.length }).toStrictEqual({
      writes: ["history 3", "history 3"],
      copies: 2,
    });
    expect(copied[0]).toMatch(/^# Leave/u);
    for (const said of [
      question,
      answer,
      "And next year?",
      "Twenty-five days.",
    ]) {
      expect(copied[0]).toContain(said);
    }
    expect(copied[0]?.indexOf(question)).toBeLessThan(
      copied[0]?.indexOf("And next year?") ?? 0
    );
  });

  it("copies the whole chat where the browser has no ClipboardItem, its earlier pages read first, and copies nothing when they don't load", async () => {
    const kept = Reflect.get(globalThis, "ClipboardItem");
    Reflect.deleteProperty(globalThis, "ClipboardItem");
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: {
        writeText: async (text: string) => {
          await Promise.resolve();
          copied.push(text);
        },
      },
    });
    try {
      await opened(leave, { paged: true });
      await choose("Copy as Markdown");
      await copiedOne();
      const whole = copied[0] ?? "";
      act(() => {
        root?.unmount();
      });
      document.body.replaceChildren();
      await settled();
      forgetActiveChats();
      await opened(leave, { paged: true, historyFails: true });
      await choose("Copy as Markdown");
      await settled();

      expect({
        whole: [question, "And next year?"].every((said) =>
          whole.includes(said)
        ),
        // Nothing copied of a chat whose earlier pages didn't load.
        copies: copied.length,
      }).toStrictEqual({ whole: true, copies: 1 });
    } finally {
      Reflect.set(globalThis, "ClipboardItem", kept);
    }
  });

  it("renames the chat where its name stands, to the name typed", async () => {
    const { writes } = await opened(leave);
    await startRename();
    const field = nameField();
    expect(document.activeElement).toBe(field);
    expect(
      field.value.slice(field.selectionStart ?? 0, field.selectionEnd ?? 0)
    ).toBe("Leave");
    await typeInto(field, "  Annual leave  ");
    await keyIn("Enter");
    expect(writes).toStrictEqual(["rename chat-1 Annual leave"]);
    expect(openField()).toBeNull();
    // The keys go on from the name.
    expect(titleButton().closest("button")).toBe(document.activeElement);
  });

  it.each([
    { typed: "   ", saved: [] },
    { typed: "Leave ", saved: [] },
    { typed: "Annual leave", saved: ["rename chat-1 Annual leave"] },
  ])(
    "saves “$typed” as the field is left only where it is a new name",
    async ({ typed, saved }) => {
      const { writes } = await opened(leave);
      await startRename();
      await typeInto(nameField(), typed);
      await act(async () => {
        nameField().blur();
        await Promise.resolve();
      });
      await settled();
      expect(writes).toStrictEqual(saved);
      expect(openField()).toBeNull();
    }
  );

  it("keeps the name as it was on Escape, which goes no further, and renames nothing", async () => {
    const { writes } = await opened(leave);
    const heard: string[] = [];
    const host = document.body;
    const hear = ({ key }: KeyboardEvent) => {
      heard.push(key);
    };
    host.addEventListener("keydown", hear);
    await startRename();
    await typeInto(nameField(), "Pay");
    await keyIn("Escape");
    host.removeEventListener("keydown", hear);
    expect(heard).toStrictEqual(["F2"]);
    expect(writes).toStrictEqual([]);
    expect(titleButton().textContent).toBe("Leave");
  });

  it("waits, read only, while core renames it, then closes; where core can't, stays open with the words typed and says so", async () => {
    const core = Promise.withResolvers<boolean>();
    let fails = false;
    const { writes } = await opened(leave, {
      rename: async () => {
        await core.promise;
        if (fails) {
          throw new Error("Core refused");
        }
      },
    });
    await startRename();
    await typeInto(nameField(), "Annual leave");
    await keyIn("Enter");
    const whileSaving = nameField().readOnly;
    fails = true;
    await act(async () => {
      core.resolve(true);
      await core.promise;
    });
    await settled();

    expect({
      whileSaving,
      stillOpen: nameField().value,
      said: (document.body.textContent ?? "").includes(
        "The chat couldn't be renamed. Try again."
      ),
      writes,
      most: nameField().maxLength,
    }).toStrictEqual({
      whileSaving: true,
      stillOpen: "Annual leave",
      said: true,
      writes: [],
      most: 200,
    });
  });

  it("opens the rename from a double-click and Enter on the name, never from one press, which moves a floating window", async () => {
    await opened(leave);
    await pressName(1);
    const byPress = openField() !== null;
    await pressName(2);
    const byDoubleClick = openField() !== null;
    await keyIn("Escape");
    // Enter on the name's button: a click that counts no presses.
    await act(async () => {
      titleButton().dispatchEvent(
        new MouseEvent("click", { bubbles: true, detail: 0 })
      );
      await Promise.resolve();
    });
    await settled();

    expect({
      byPress,
      byDoubleClick,
      byEnter: openField() !== null,
    }).toStrictEqual({ byPress: false, byDoubleClick: true, byEnter: true });
  });

  it("deletes the chat only once the person confirms, and leaves it for a new chat", async () => {
    setActiveChat("chat-1", "chat");
    const { writes, router } = await opened(leave);
    await choose("Delete");
    expect(writes).toStrictEqual([]);
    expect(
      document.querySelector('[role="alertdialog"]')?.textContent
    ).toContain("Delete “Leave”?");
    await press(dialogButton("Delete"));
    expect(writes).toStrictEqual(["remove chat-1"]);
    expect(activeChat()).toBeUndefined();
    expect(router.state.location.searchStr).toBe("");
  });

  it("copies and downloads nothing until the chat's messages are in", async () => {
    const { answerWatch } = await opened(leave, { slow: true });
    await openMenu();
    const items = [
      "Copy as Markdown",
      "Download as Markdown",
      "Download as PDF",
    ];
    expect(items.map(disabled)).toStrictEqual(["true", "true", "true"]);

    await answerWatch();
    expect(items.map(disabled)).toStrictEqual([null, null, null]);
  });

  it("leaves the name being typed when another chat opens, renaming neither", async () => {
    const other: ChatSummary = { ...leave, id: "chat-2", title: "Pay" };
    const { writes, router } = await opened(leave, { others: [other] });
    await startRename();
    expect(document.querySelector('input[aria-label="Rename"]')).not.toBeNull();

    act(() => {
      router.history.push("/?chat=chat-2");
    });
    await settled();
    expect(document.querySelector('input[aria-label="Rename"]')).toBeNull();
    expect(titleButton().textContent).toBe("Pay");
    expect(writes).toStrictEqual([]);
  });
});
