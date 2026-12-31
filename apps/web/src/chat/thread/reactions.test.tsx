// @vitest-environment happy-dom
import { setImmediate } from "node:timers/promises";

import type {
  ChatMessage,
  ChatRating,
  ChatsApi,
  ChatUpdate,
} from "@grasp-os/shared/chat";
import { toast, Toaster } from "@grasp-os/ui/components/toast";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import { act, useEffect, useState } from "react";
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

import { useFollowedChat } from "../chat-watch.ts";
import { emojiIn } from "./emoji-data.ts";
import { ChatThread } from "./thread.tsx";

// A person's reaction to an answer, in a chat the tab follows: chosen,
// changed and taken back, however core's answers come in.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const notSaved = "Your reaction wasn't saved. Try again.";

/** A reaction the page asked core to keep. */
interface Save {
  chat: string;
  answer: number;
  emoji: string | null;
  /** Answers it, while core answers none by itself (`held`). */
  done: PromiseWithResolvers<null>;
}

let root: Root | undefined;
/** What core was asked to keep, in order. */
const saves: Save[] = [];
/** Whether the thread is a Soul's: its answers' actions stand beside their bubbles. */
let withSoul = false;
/** Whether core leaves each save unanswered, for the test to answer. */
let held = false;
/** Sends an update of a chat, as core does. */
const watching = new Map<string, (update: ChatUpdate) => void>();
/** Shows another chat in the same thread. */
let goTo: (chat: string) => void = () => {
  throw new Error("No thread is shown.");
};
/** The tab keeps the last view of each chat: every test has its own. */
let tests = 0;
let first = "";
let second = "";

/** The answer each chat has, under the same ID. */
const answerWith = (rating: ChatRating | undefined): ChatMessage => ({
  id: 2,
  role: "assistant",
  text: "4.",
  ...(rating === undefined ? {} : { rating }),
  code: [],
  tools: [],
  end: "done",
  at: "2026-10-27T09:00:05.000Z",
});

const updateOf = (
  rating: ChatRating | undefined,
  more: Partial<ChatUpdate> = {}
): ChatUpdate => ({
  messages: [
    {
      id: 1,
      role: "user",
      text: "What is 2 + 2?",
      at: "2026-10-27T09:00:00.000Z",
    },
    answerWith(rating),
  ],
  partial: null,
  running: false,
  stopped: null,
  cutOff: false,
  checking: false,
  waiting: null,
  worked: [],
  older: false,
  ...more,
});

/** The thread of the chat the tab follows, the first until it goes to another. */
const Page = () => {
  const [chatId, setChatId] = useState(first);
  useEffect(() => {
    goTo = setChatId;
  }, []);
  const { view } = useFollowedChat(chatId);
  return (
    <ChatThread
      chatId={chatId}
      held={new Map()}
      loaded={view.loaded}
      messages={view.messages}
      onRetry={undefined}
      partial={view.partial}
      running={view.running}
      {...(withSoul
        ? { soul: { name: "Ada", hue: "leaf", shape: "oval" } }
        : {})}
      sourceNames={new Map()}
    />
  );
};

/** The last button shown that is named `name`. */
const button = (name: string) =>
  [...document.querySelectorAll<HTMLElement>("button[aria-label]")].findLast(
    (each) =>
      each.getAttribute("aria-label") === name &&
      each.closest("[inert]") === null
  );

/** Opens the first chat, whose answer has the reaction `kept`; the second's has none. */
const open = async (kept?: string): Promise<void> => {
  const chats: Pick<ChatsApi, "rate"> & { watch: unknown } = {
    watch: async (
      chat: string,
      _after: number | null,
      onUpdate: (update: ChatUpdate) => void
    ) => {
      watching.set(chat, onUpdate);
      onUpdate(
        updateOf(
          chat === first && kept !== undefined ? { value: kept } : undefined
        )
      );
      return await Promise.withResolvers<never>().promise;
    },
    rate: async (chat, answer, rating) => {
      const done = Promise.withResolvers<null>();
      saves.push({ chat, answer, emoji: rating?.value ?? null, done });
      if (!held) {
        done.resolve(null);
      }
      await done.promise;
    },
  };
  const core = {
    withSession: async <T,>(
      run: (session: { chats: typeof chats }) => Promise<T>
    ): Promise<T> => await run({ chats }),
  };
  const router = createRouter({
    routeTree: createRootRoute({ component: Page }),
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
        <Toaster />
      </I18nProvider>
    );
    await router.load();
  });
  await vi.waitFor(() => {
    expect(button("React")).toBeDefined();
  });
};

const press = async (name: string) => {
  await act(async () => {
    const pressed = button(name);
    if (pressed === undefined) {
      throw new Error(`No button is named ${name}`);
    }
    pressed.click();
    await setImmediate();
  });
};
const choose = async (name: string) => {
  await press("React");
  await press(name);
};
/** Does `what`, and lets what follows from it show. */
const settled = async (what: () => void) => {
  await act(async () => {
    what();
    await setImmediate();
  });
};
/** Answers the save at `at`, or refuses it. */
const answerSave = async (at: number, kept: boolean) => {
  await settled(() => {
    const { done } = saves[at] ?? {};
    if (kept) {
      done?.resolve(null);
    } else {
      done?.reject(new Error("Core can't be reached."));
    }
  });
};
/** What the person's own reaction is, as it stands beside the actions. */
const own = () =>
  document.querySelector(
    ':not([inert]) > button[aria-label^="Remove your reaction"]'
  )?.textContent;
const asked = () => saves.map(({ emoji }) => emoji);

describe.each([
  { of: "Grasp", soul: false },
  { of: "a Soul", soul: true },
])("a reaction to an answer of $of", ({ soul }) => {
  beforeEach(() => {
    withSoul = soul;
    tests += 1;
    first = `first-${tests}`;
    second = `second-${tests}`;
  });

  afterEach(() => {
    act(() => {
      toast.dismiss();
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    saves.length = 0;
    held = false;
    vi.restoreAllMocks();
  });

  it("is picked from those at hand, changed, and taken back by a press on it or by picking it again", async () => {
    await open();
    await choose("Like");
    await press("React");
    expect(button("Like")?.getAttribute("aria-pressed")).toBe("true");
    await press("Love");
    expect(own()).toBe("❤️");
    await press("Remove your reaction, Love");
    // The focus stands where another is chosen, never on what went.
    expect(document.activeElement?.getAttribute("aria-label")).toBe("React");
    await choose("Love");
    await choose("Love");
    expect(own()).toBeUndefined();
    expect(asked()).toStrictEqual(["👍", "❤️", null, "❤️", null]);
  });

  it("goes back to the one core keeps, and says so, when a new one isn't saved", async () => {
    held = true;
    await open("❤️");
    await press("Remove your reaction, Love");
    expect(own()).toBeUndefined();
    await answerSave(0, false);
    expect(own()).toBe("❤️");
    expect(document.body.textContent).toContain(notSaved);
  });

  it("stays the one chosen last when the one before it isn't saved, each sent once the one before is done", async () => {
    held = true;
    await open();
    await choose("Like");
    await choose("Love");
    expect(asked()).toStrictEqual(["👍"]);
    await answerSave(0, false);
    expect(asked()).toStrictEqual(["👍", "❤️"]);
    expect(own()).toBe("❤️");
    await answerSave(1, true);
    expect(own()).toBe("❤️");
    expect(document.body.textContent).not.toContain(notSaved);
  });

  it("goes back to the last one saved when the ones after it aren't", async () => {
    held = true;
    await open("👀");
    await choose("Like");
    await choose("Love");
    await choose("Wow");
    await answerSave(0, true);
    await answerSave(1, false);
    expect(own()).toBe("😮");
    await answerSave(2, false);
    expect(own()).toBe("👍");
    expect(document.body.textContent.split(notSaved)).toHaveLength(2);
  });

  it("is that chat's alone, when another opens while it is saved", async () => {
    held = true;
    await open("👀");
    await choose("Love");
    await settled(() => {
      goTo(second);
    });
    // The same answer ID, in the same place.
    expect(own()).toBeUndefined();
    await choose("Like");
    // Another chat's never waits for it.
    expect(saves.map(({ chat, emoji }) => [chat, emoji])).toStrictEqual([
      [first, "❤️"],
      [second, "👍"],
    ]);
    await answerSave(1, true);
    await answerSave(0, false);
    expect(own()).toBe("👍");
    expect(document.body.textContent).not.toContain(notSaved);
    await settled(() => {
      goTo(first);
    });
    expect(own()).toBe("👀");
  });

  it("follows what core says of it later, chosen here before or not", async () => {
    await open();
    await choose("Love");
    expect(own()).toBe("❤️");
    // Another tab's, as core sends the chat anew.
    await settled(() => {
      watching.get(first)?.(updateOf({ value: "👀" }));
    });
    expect(own()).toBe("👀");
  });

  it("isn't shown while its answer still goes on", async () => {
    await open("❤️");
    expect(own()).toBe("❤️");
    await settled(() => {
      watching.get(first)?.(updateOf({ value: "❤️" }, { running: true }));
    });
    expect(own()).toBeUndefined();
  });

  it("leaves no room behind once it faded", async () => {
    await open("❤️");
    await press("Remove your reaction, Love");
    const fading = document.querySelector("[inert]:has(> button)");
    expect(fading?.textContent).toBe("❤️");
    // Its button's own transitions end inside it: it still fades.
    await settled(() => {
      fading?.firstElementChild?.dispatchEvent(
        new Event("transitionend", { bubbles: true })
      );
    });
    expect(fading?.isConnected).toBeTruthy();
    await settled(() => {
      fading?.dispatchEvent(new Event("transitionend", { bubbles: true }));
    });
    expect(fading?.isConnected).toBeFalsy();
  });

  it("leaves at once with less motion", async () => {
    vi.spyOn(window, "matchMedia").mockImplementation((query) =>
      Object.assign(new EventTarget(), {
        matches: query === "(prefers-reduced-motion: reduce)",
        media: query,
        onchange: null,
        addListener: vi.fn<() => void>(),
        removeListener: vi.fn<() => void>(),
      })
    );
    await open("❤️");
    await press("Remove your reaction, Love");
    expect(document.querySelector("[inert]:has(> button)")).toBeNull();
  });

  it("is picked from those at hand again when the grid came after they were closed", async () => {
    await open();
    await press("React");
    act(() => {
      button("More emoji")?.click();
    });
    act(() => {
      button("React")?.click();
    });
    await act(async () => {
      await emojiIn("en");
      await import("./emoji-grid.tsx");
      await setImmediate();
    });
    await press("React");
    expect(button("Like")).toBeDefined();
  });

  it("takes any emoji of the grid, found by its name", async () => {
    await open();
    await press("React");
    await press("More emoji");
    const search = await vi.waitFor(() => {
      const field = document.activeElement;
      if (field?.getAttribute("aria-label") !== "Search emoji") {
        throw new Error("The grid isn't open yet");
      }
      return field;
    });
    /** Searches for `words`, until the grid says whether it found any. */
    const searchFor = async (words: string, found: boolean) => {
      act(() => {
        Object.getOwnPropertyDescriptor(
          HTMLInputElement.prototype,
          "value"
        )?.set?.call(search, words);
        search.dispatchEvent(new InputEvent("input", { bubbles: true }));
      });
      await vi.waitFor(async () => {
        await act(async () => {
          await setImmediate();
        });
        if (document.body.textContent.includes("No emoji found.") === found) {
          throw new Error(`The grid hasn't searched for ${words} yet`);
        }
      });
    };
    await searchFor("nothing has this name", false);
    await searchFor("flamingo", true);
    // Enter takes the first found.
    await act(async () => {
      search.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true })
      );
      await setImmediate();
    });
    expect(button("React")?.getAttribute("aria-expanded")).toBe("false");
    expect(asked()).toStrictEqual(["🦩"]);
  });
});
