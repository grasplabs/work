// @vitest-environment happy-dom
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { chatPresence, placementOn, useChatPresence } from "./chat-presence.ts";
import type { ChatPresence } from "./chat-presence.ts";

// Where the chat opens on a page: where it was put, where the page allows
// it, or where the page allows first; nowhere on a page that allows none.
// What shows by it is drawn again only as it changes: a page read again
// tells the router's matches step by step, and the frame and the page
// beside the chat would be drawn at each.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

describe(placementOn, () => {
  it("opens where it was put, where the page allows it", () => {
    expect(placementOn(chatPresence.everywhere, "floating")).toBe("floating");
  });

  it("opens where the page allows first, where it doesn't allow that", () => {
    expect(placementOn(chatPresence.docked, "floating")).toBe("docked");
  });

  it("opens nowhere on a page that allows it nowhere", () => {
    expect(placementOn(chatPresence.hidden, "docked")).toBeUndefined();
  });
});

describe(useChatPresence, () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
  });

  it("is the page's own once it is gone to, and draws nothing again as the page is read again", async () => {
    const drawn: (readonly string[])[] = [];
    const Frame = () => {
      drawn.push(useChatPresence().placements);
      return null;
    };
    const top = createRootRoute({
      component: () => (
        <>
          <Frame />
          <Outlet />
        </>
      ),
    });
    const pageAt = (path: string, chat?: ChatPresence) =>
      createRoute({
        getParentRoute: () => top,
        path,
        loader: async () => await Promise.resolve(path),
        ...(chat === undefined ? {} : { staticData: { chat } }),
      });
    const router = createRouter({
      routeTree: top.addChildren([
        pageAt("/apps"),
        pageAt("/workflows", chatPresence.hidden),
      ]),
      history: createMemoryHistory({ initialEntries: ["/apps"] }),
    });
    await act(async () => {
      root = createRoot(document.createElement("div"));
      root.render(<RouterProvider router={router} />);
      await router.load();
    });
    const opened = drawn.splice(0).at(-1);
    await act(async () => {
      await router.invalidate();
    });
    const readAgain = drawn.splice(0);
    await act(async () => {
      await router.navigate({ to: "/workflows" });
    });

    expect({ opened, readAgain, gone: drawn.at(-1) }).toStrictEqual({
      opened: chatPresence.everywhere.placements,
      readAgain: [],
      gone: chatPresence.hidden.placements,
    });
  });
});
