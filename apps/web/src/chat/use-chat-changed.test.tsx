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
 * Renames a chat on the page at `path`, which the frame shows once it read
 * its own again: how often the page's loader ran for it.
 */
const readAfterRename = async (path: string) => {
  const session = {
    chats: {
      rename: async () => {
        await Promise.resolve();
      },
    },
  };
  let frameReads = 0;
  const core = {
    withSession: async <T,>(
      action: (reached: typeof session) => Promise<T>
    ): Promise<T> => await action(session),
  };
  const page = vi.fn<() => null>(() => null);
  const counted: FrameRead<number> = {
    ...waiting,
    read: async (reached) => {
      frameReads += 1;
      return await waiting.read(reached);
    },
  };
  const Frame = () => {
    useFrameRead(counted);
    const { onRename } = useRenameChat("chat-1");
    return (
      <>
        <button
          onClick={() => {
            void onRename("Board report");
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
    createRoute({ getParentRoute: () => shell, path: at, loader: page });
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
  page.mockClear();
  frameReads = 0;
  await act(async () => {
    host.querySelector("button")?.click();
    await Promise.resolve();
  });
  await vi.waitFor(() => {
    expect(frameReads).toBe(1);
  });
  return page.mock.calls.length;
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
      // oxlint-disable-next-line no-await-in-loop -- one page after another
      read[path] = await readAfterRename(path);
    }
    expect(read).toStrictEqual({
      "/chats/c-1": 1,
      "/inbox": 1,
      "/apps/a-1": 0,
      "/workflows/w-1": 0,
    });
  });
});
