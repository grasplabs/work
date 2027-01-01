// @vitest-environment happy-dom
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
import { describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import type { Mock } from "vite-plus/test";

import { useFrameRead } from "../frame/frame-read.ts";
import type { FrameRead } from "../frame/frame-read.ts";
import { useRenameChat } from "./chat-more.tsx";

// What a chat renamed beside a page reads again: a page that names the
// person's chats itself, and never an App or a workflow, whose whole
// screen would be read and drawn again for it.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

const waiting: FrameRead<number> = {
  name: "waiting",
  read: async (core) =>
    await core.withSession(async () => await Promise.resolve(1)),
};

/**
 * The page at `path`, every page's loader `page`. `rename` renames a chat
 * on it and waits until the frame read its own again for it; `startRename`
 * stops once the rename saved so a test can settle a held navigation first.
 */
const shownAt = async (
  path: string,
  page: Mock<(at: string) => Promise<null>>
) => {
  const session = {
    chats: {
      rename: async () => {
        await Promise.resolve();
      },
    },
  };
  let frameReads = 0;
  let onSaved: (() => void) | undefined;
  let onStarted: ((pending: Promise<void>) => void) | undefined;
  const saved = () => {
    onSaved?.();
  };
  const started = (pending: Promise<void>) => {
    onStarted?.(pending);
  };
  const core = {
    withSession: async <T,>(
      action: (reached: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const counted: FrameRead<number> = {
    ...waiting,
    read: async (reached) => {
      frameReads += 1;
      return await waiting.read(reached);
    },
  };
  const Frame = () => {
    useFrameRead(counted);
    const { onRename } = useRenameChat("chat-1", saved);
    return (
      <>
        <button
          onClick={() => {
            started(onRename("Board report"));
          }}
          type="button"
        >
          Rename
        </button>
        <Outlet />
      </>
    );
  };
  const rootRoute = createRootRoute();
  const shell = createRoute({
    getParentRoute: () => rootRoute,
    id: "_shell",
    component: Frame,
  });
  const under = (at: string) =>
    createRoute({
      getParentRoute: () => shell,
      path: at,
      loader: async () => await page(at),
    });
  const router: AnyRouter = createRouter({
    routeTree: rootRoute.addChildren([
      shell.addChildren([
        under("/chats/$chatId"),
        under("/inbox"),
        under("/apps/$app"),
        under("/workflows/$workflow"),
      ]),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
    context: { core },
  });
  const host = document.createElement("div");
  document.body.append(host);
  const root = createRoot(host);
  onTestFinished(() => {
    act(() => {
      root.unmount();
    });
    host.remove();
  });
  await act(async () => {
    root.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider router={router} />
      </I18nProvider>
    );
    await router.load();
  });
  const startRename = async (): Promise<{ done: Promise<void> }> => {
    frameReads = 0;
    const renameSaved = Promise.withResolvers<null>();
    onSaved = () => {
      renameSaved.resolve(null);
    };
    let done: Promise<void> | undefined;
    onStarted = (pending) => {
      done = pending;
    };
    await act(async () => {
      host.querySelector("button")?.click();
      await renameSaved.promise;
    });
    return { done: done ?? Promise.resolve() };
  };
  const rename = async () => {
    await startRename();
    await vi.waitFor(() => {
      expect(frameReads).toBeGreaterThan(0);
    });
  };
  return { router, rename, startRename, frameReads: () => frameReads };
};

describe("a chat renamed beside a page", () => {
  it("reads the page again after a rename only where the page names the person's chats, and what the frame shows everywhere", async () => {
    const read: Record<string, number> = {};
    for (const path of [
      "/chats/c-1",
      "/inbox",
      "/apps/a-1",
      "/workflows/w-1",
    ]) {
      const page = vi.fn<(at: string) => Promise<null>>(
        async () => await Promise.resolve(null)
      );
      // oxlint-disable-next-line no-await-in-loop -- one page after another
      const { rename } = await shownAt(path, page);
      page.mockClear();
      // oxlint-disable-next-line no-await-in-loop -- as above
      await rename();
      read[path] = page.mock.calls.length;
    }
    expect(read).toStrictEqual({
      "/chats/c-1": 1,
      "/inbox": 1,
      "/apps/a-1": 0,
      "/workflows/w-1": 0,
    });
  });

  it("has Home read the chats again where one is renamed while Home is on its way", async () => {
    const first = Promise.withResolvers<null>();
    let homeReads = 0;
    const page = vi.fn<(at: string) => Promise<null>>(async (at) => {
      if (at !== "/inbox") {
        return null;
      }
      homeReads += 1;
      return homeReads === 1 ? await first.promise : null;
    });
    const { router, rename } = await shownAt("/apps/a-1", page);
    act(() => {
      void router.navigate({ to: "/inbox" });
    });
    await vi.waitFor(() => {
      expect(homeReads).toBe(1);
    });
    await rename();
    first.resolve(null);
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe("/inbox");
      expect(router.state.status).toBe("idle");
    });
    expect(homeReads).toBe(2);
  });

  it("reads what the frame shows again where a chat is renamed on the way from Home to an App", async () => {
    const first = Promise.withResolvers<null>();
    let appReads = 0;
    const page = vi.fn<(at: string) => Promise<null>>(async (at) => {
      if (at !== "/apps/$app") {
        return null;
      }
      appReads += 1;
      return appReads === 1 ? await first.promise : null;
    });
    const { router, startRename, frameReads } = await shownAt("/inbox", page);
    act(() => {
      void router.navigate({ to: "/apps/$app", params: { app: "a-1" } });
    });
    await vi.waitFor(() => {
      expect(appReads).toBe(1);
    });
    const { done } = await startRename();
    first.resolve(null);
    await act(async () => {
      await done;
    });
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe("/apps/a-1");
      expect(router.state.status).toBe("idle");
    });
    expect(frameReads()).toBeGreaterThan(0);
  });
});
