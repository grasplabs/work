// @vitest-environment happy-dom
import { AppShellSidebar } from "@grasp-os/ui/blocks/app-shell-01/app-shell-01";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
import { Toaster } from "@grasp-os/ui/components/toast";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { act } from "react";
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

import { ChatSwitcherProvider, useChatsSearch } from "./chat-switcher.tsx";
import type { LoadWindow } from "./chat-switcher.tsx";

// The chats window as its code comes: ahead, late or not at all. What the
// window itself does is chat-switcher.test.tsx's: here a plain element stands
// in for its file, whose loading each test decides.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

/** Settles each load of the window's file, in the order they were asked for. */
const loads: PromiseWithResolvers<boolean>[] = [];

/** In the window's place: what it was opened with. */
const StandIn = ({ open, typed }: { open: boolean; typed: string }) => (
  <output hidden={!open}>{typed}</output>
);

const load: LoadWindow = async () => {
  const asked = Promise.withResolvers<boolean>();
  loads.push(asked);
  await asked.promise;
  return StandIn;
};

let root: Root | undefined;

const Sidebar = () => (
  <SidebarProvider>
    <AppShellSidebar {...useChatsSearch()}>
      <nav aria-label="Main" />
    </AppShellSidebar>
  </SidebarProvider>
);

/** A page in the frame with the chat's box in focus, whose sidebar search is the chats window. */
const shown = async () => {
  const host = document.createElement("div");
  const box = document.createElement("textarea");
  document.body.append(host, box);
  await act(async () => {
    root = createRoot(host);
    root.render(
      <I18nProvider i18n={i18n}>
        <ChatSwitcherProvider load={load}>
          <Sidebar />
          <Toaster />
        </ChatSwitcherProvider>
      </I18nProvider>
    );
    await Promise.resolve();
  });
  box.focus();
};

/** Presses keys one after another in the box, and gives those that reached it. */
const press = (...keys: string[]): string[] => {
  const reached: string[] = [];
  const box = document.querySelector("textarea");
  const heard = ({ key }: KeyboardEvent) => {
    reached.push(key);
  };
  box?.addEventListener("keydown", heard);
  for (const key of keys) {
    act(() => {
      box?.dispatchEvent(
        new KeyboardEvent("keydown", {
          key: key === "⌘K" ? "k" : key,
          ctrlKey: key === "⌘K",
          bubbles: true,
          cancelable: true,
        })
      );
    });
  }
  box?.removeEventListener("keydown", heard);
  return reached;
};

/** What the window was opened with, while it is open. */
const opened = () =>
  document.querySelector("output:not([hidden])")?.textContent;

/** Lets the page stand for a while, and what it started settle. */
const later = async (): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(10_000);
  });
};

/** Ends load number `at` of the window's file. */
const ends = async (at: number, came: boolean): Promise<void> => {
  const asked = loads[at];
  if (asked === undefined) {
    throw new Error(`The window's file was not loaded ${at + 1} times`);
  }
  await act(async () => {
    if (came) {
      asked.resolve(true);
    } else {
      asked.reject(new TypeError("Failed to fetch"));
    }
    await vi.advanceTimersByTimeAsync(1);
  });
};

describe("the chats window's code", () => {
  beforeEach(() => {
    loads.length = 0;
    vi.useFakeTimers();
  });

  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("comes a while after the page, and the first ⌘K then opens the window within the press", async () => {
    await shown();
    const before = loads.length;
    await later();
    await ends(0, true);

    press("⌘K");

    expect({ before, opened: opened() }).toStrictEqual({
      before: 0,
      opened: "",
    });
  });

  it("keeps what is typed while it loads for the search, and none of it reaches the box", async () => {
    await shown();
    press("⌘K");
    const reached = press("l", "e", "s", "Backspace", "a", "Shift", "Enter");
    await ends(0, true);

    expect({ reached, opened: opened() }).toStrictEqual({
      reached: ["Shift"],
      opened: "lea",
    });
    expect(press("x")).toStrictEqual(["x"]);
  });

  it("opens nothing once closed again while it loads, by Escape or the same keys, and the box types on", async () => {
    await shown();
    press("⌘K", "a", "Escape");
    const afterEscape = press("b");
    press("⌘K", "⌘K");
    const afterKeys = press("c");
    await ends(0, true);
    const closed = opened();
    press("⌘K");

    expect({ afterEscape, afterKeys, closed, open: opened() }).toStrictEqual({
      afterEscape: ["b"],
      afterKeys: ["c"],
      closed: undefined,
      open: "",
    });
  });

  it("says so when it doesn't load, gives the box its keys back, and loads again with the next press", async () => {
    await shown();
    await later();
    await ends(0, false);
    const quiet = document.body.textContent;
    press("⌘K");
    await ends(1, false);
    await vi.waitFor(() => {
      expect(document.body.textContent).toContain(
        "Search didn't load. Try again, or reload the page."
      );
    });
    const reached = press("a");
    press("⌘K");
    await ends(2, true);

    expect(quiet).not.toContain("Search didn't load");
    expect({ reached, opened: opened() }).toStrictEqual({
      reached: ["a"],
      opened: "",
    });
  });
});
