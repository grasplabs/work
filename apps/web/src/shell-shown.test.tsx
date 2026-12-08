// @vitest-environment happy-dom
import type { ChatListUpdate } from "@grasp-os/shared/chat";
import type { Identity } from "@grasp-os/shared/rpc";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  Link,
  Outlet,
  RouterProvider,
} from "@tanstack/react-router";
import type { AnyRoute } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { CoreConnection } from "./core-connection.ts";
import { navigation, readAheadFor } from "./navigation.ts";
import { Route as shellRoute } from "./routes/_shell.tsx";
import { coreStandIn } from "./test-core.ts";
import { untilShown } from "./test-dom.ts";

// The shell, its frame and a page in it, as the app mounts them, against
// core faked as the frame reaches it: the frame shows whatever loaded the
// shell last. How it could go wrong, each tried below: the shell read
// again (`invalidate`, as a change of language does) and then mounted
// afresh, as the app mounts its routes in each language; the shell's
// link read ahead from a page outside it (a decision's) and then
// clicked; the shell left and entered again after it was read again.
// Each shows the frame and the page, never nothing.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

let root: Root | undefined;

const member: Identity = {
  userId: "user-1",
  email: "user-1@acme.test",
  name: "Anna",
  role: "user",
  teams: [],
  staff: false,
  expiresAt: "2099-01-01T00:00:00.000Z",
};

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

/**
 * Core as the frame reaches it: the person, the onboarding behind the
 * company, the organization's name, no chats, no models; anything else
 * refused, as while core can't be read.
 */
const frameCore = (): CoreConnection => {
  const answers: Record<string, (...args: never[]) => unknown> = {
    "onboarding.behind": () => true,
    "organization.get": () => ({
      name: "Acme",
      timeZone: "UTC",
      dataRegion: "eu",
      signInDomains: [],
      inbox: null,
      logo: null,
    }),
    "chats.offered": () => ({ models: [], efforts: {} }),
    "chats.watchList": (onUpdate: (update: ChatListUpdate) => void) => {
      onUpdate({
        kind: "first",
        chats: [],
        archived: 0,
        searchComplete: true,
      });
      return {
        release: async () => {
          await Promise.resolve();
        },
        endedBy: async () => await Promise.resolve(null),
        [Symbol.dispose]: () => {
          // Nothing to let go of.
        },
      };
    },
  };
  const session = new Proxy(
    {},
    {
      get: (_, part) =>
        part === "whoami"
          ? async () => await Promise.resolve(member)
          : new Proxy(
              {},
              {
                get:
                  (__, method) =>
                  async (...args: never[]) => {
                    await Promise.resolve();
                    const answer = answers[`${String(part)}.${String(method)}`];
                    if (answer === undefined) {
                      throw new Error("Not in this test");
                    }
                    return answer(...args);
                  },
              }
            ),
    }
  );
  return new CoreConnection({
    onSessionEnded: () => {
      // Nobody signs out here.
    },
    connect: () =>
      coreStandIn({ authenticate: async () => await Promise.resolve(session) })
        .api,
    watchPage: () => {
      // The page never comes back to the tab here.
    },
  });
};

/**
 * The app's shell with a page in it (`/`), and a page outside it
 * (`/outside`) with a link to that one, opened on the first, mounted as the
 * app mounts its routes; `remount` mounts them afresh, as in another
 * language (app-routes.tsx).
 */
const opened = async (path: "/") => {
  const core = frameCore();
  const top = createRootRoute({ component: Outlet });
  // SAFETY: a place in the tree, as routeTree.gen.ts gives the shell.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const shell: AnyRoute = shellRoute.update({
    id: "_shell",
    getParentRoute: () => top,
  } as never);
  const router = createRouter({
    routeTree: top.addChildren([
      shell.addChildren([
        createRoute({
          getParentRoute: () => shell,
          path: "/",
          component: () => <p data-page="start">Start</p>,
        }),
      ]),
      createRoute({
        getParentRoute: () => top,
        path: "/outside",
        component: () => <Link to="/">To the start</Link>,
      }),
    ]),
    history: createMemoryHistory({ initialEntries: [path] }),
    context: {
      core,
      readAhead: (identity: Identity) => {
        readAheadFor(router, identity);
      },
    },
    ...navigation(),
  });
  const host = document.createElement("div");
  document.body.append(host);
  const mount = (key: string): void => {
    root?.render(
      <I18nProvider i18n={i18n}>
        <RouterProvider key={key} router={router} />
      </I18nProvider>
    );
  };
  await act(async () => {
    root = createRoot(host);
    mount("en");
    await router.load();
  });
  await settled();
  return {
    router,
    remount: async (): Promise<void> => {
      act(() => {
        mount("nl");
      });
      await settled();
    },
    go: async (to: "/" | "/outside"): Promise<void> => {
      act(() => {
        router.history.push(to);
      });
      await settled();
    },
    invalidate: async (): Promise<void> => {
      await act(async () => {
        await router.invalidate();
      });
      await settled();
    },
  };
};

/** Whether the page shows, and the frame's sidebar beside it. */
const shown = () => ({
  page: document.querySelector('[data-page="start"]') !== null,
  frame: document.querySelector('[data-sidebar="sidebar"]') !== null,
});

describe("the shell", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    document.body.replaceChildren();
    vi.useRealTimers();
  });

  it("shows the frame and the page when mounted afresh after it was read again, as after a change of language", async () => {
    const tab = await opened("/");
    await tab.invalidate();

    await tab.remount();

    expect(shown()).toStrictEqual({ page: true, frame: true });
  });

  it("shows the frame and the page on the click of its link read ahead from a page outside it", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const tab = await opened("/");
    await tab.go("/outside");
    // Past the router's 30 s a read ahead keeps: pointing at the link
    // reads the shell again.
    vi.setSystemTime(Date.now() + 30_001);
    await untilShown("a");
    const link = document.querySelector<HTMLAnchorElement>("a");
    act(() => {
      link?.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    // Past the router's 50 ms before it reads ahead, and what that starts.
    await act(async () => {
      const { promise, resolve } = Promise.withResolvers<boolean>();
      setTimeout(() => {
        resolve(true);
      }, 100);
      await promise;
    });
    await settled();

    await act(async () => {
      link?.click();
      await Promise.resolve();
    });
    await settled();

    expect(shown()).toStrictEqual({ page: true, frame: true });
  });

  it("shows the frame and the page when entered again after it was read again and left", async () => {
    const tab = await opened("/");
    await tab.invalidate();
    await tab.go("/outside");

    await tab.go("/");

    expect(shown()).toStrictEqual({ page: true, frame: true });
  });
});
