// @vitest-environment happy-dom
import type { Blueprint } from "@grasp-os/shared/apps";
import { blueprintIdSchema } from "@grasp-os/shared/ids";
import type { Identity } from "@grasp-os/shared/rpc";
import { SidebarProvider } from "@grasp-os/ui/components/sidebar";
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
import { act } from "react";
import { createRoot } from "react-dom/client";
import type { Root } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { CoreConnection } from "../core-connection.ts";
import { navigation } from "../navigation.ts";
import { Route as startRoute } from "../routes/_shell.index.tsx";
import { coreStandIn } from "../test-core.ts";
import { preloadThread } from "./chat-body.tsx";
import { GlobalChatProvider } from "./global-chat.tsx";

// Make something, opened from a link, through Chat's page's own route as
// the app has it: the route reads the ideas to start from before the page
// changes, so the page it changes to has its question, its box and its
// ideas from its first draw, centred together as it is laid out, and
// nothing comes in under the box after it. The change of address is what
// the page's fade (navigation.ts) is taken of, here as in the browser. Ideas that didn't load
// leave the page as it is without them, never in error.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The route's own code, which its component brings in a file of its own (the
// router plugin's code splitting), and the thread's, which Chat's page loads
// ahead as it shows: fetched while this file loads, before any hook or test
// runs, so none of the time one is given goes to it, however busy the machine
// is.
await Promise.all([startRoute.options.component?.preload?.(), preloadThread()]);

let root: Root | undefined;

/** The tab's connection, ended as its test ends. */
let connection: CoreConnection | undefined;

const builder: Identity = {
  userId: "user-1",
  email: "user-1@acme.test",
  name: "Anna",
  role: "builder",
  teams: [],
  staff: false,
  expiresAt: "2026-12-31T09:00:00.000Z",
};

const blueprint: Blueprint = {
  id: blueprintIdSchema.parse("blueprint-1"),
  name: "Service desk",
  description: "Every client question, until it's solved.",
  app: null,
  version: null,
  markedBy: null,
  markedAt: "2026-10-01T08:00:00.000Z",
  permissions: [],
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
 * Core as the page reaches it: who is signed in, and the blueprints as
 * `blueprints` answers them; anything else the page asks of it (the
 * models to ask with) not yet, so the page shows as it does the moment
 * it opens.
 */
const session = (blueprints: () => Promise<Blueprint[]>): unknown => {
  const answers: Record<string, () => unknown> = {
    whoami: () => builder,
    "apps.blueprints.list": blueprints,
  };
  const at = (path: string[]): unknown =>
    new Proxy(
      () => {
        // Only a call made on it counts.
      },
      {
        // Never a promise itself: only what a call hands back is.
        get: (_target, key) =>
          key === "then" || typeof key === "symbol"
            ? undefined
            : at([...path, key]),
        apply: async () => {
          const answer = answers[path.join(".")];
          if (answer === undefined) {
            return await Promise.withResolvers<never>().promise;
          }
          return await answer();
        },
      }
    );
  return at([]);
};

/**
 * The browser's view transitions, as the page's fade has them
 * (navigation.ts, navigation.test.tsx): the change of page is made in
 * the transition's update, at once, where whatever it draws is what the
 * fade lands on.
 */
const browserFade = (): void => {
  // The router asks `window.CSS`, a new one on each read in happy-dom:
  // the one this file sees, every time.
  vi.spyOn(window, "CSS", "get").mockReturnValue(CSS);
  vi.spyOn(CSS, "supports").mockImplementation(
    (condition: string) =>
      condition === "selector(:active-view-transition-type(a))"
  );
  Reflect.set(
    document,
    "startViewTransition",
    (options: { update: () => Promise<void> }) => {
      const done = options.update();
      return { updateCallbackDone: done, ready: done, finished: done };
    }
  );
};

/** The Apps page, with a link to Make something for an App, as its own. */
const shown = async (blueprints: () => Promise<Blueprint[]>) => {
  connection = new CoreConnection({
    onSessionEnded: () => {
      // Nobody signs out here.
    },
    connect: () =>
      coreStandIn({
        authenticate: async () => await Promise.resolve(session(blueprints)),
      }).api,
    watchPage: () => {
      // The page never comes back to the tab here.
    },
  });
  browserFade();
  const top = createRootRoute({ component: Outlet });
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: builder }),
    component: () => (
      <SidebarProvider>
        <GlobalChatProvider>
          <Outlet />
        </GlobalChatProvider>
      </SidebarProvider>
    ),
  });
  const apps = createRoute({
    getParentRoute: () => shell,
    path: "/apps",
    component: () => (
      <>
        <h1>Apps</h1>
        <Link search={{ make: "app" }} to="/">
          Build new app
        </Link>
      </>
    ),
  });
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const place = { id: "/", path: "/", getParentRoute: () => shell } as never;
  // Chat's page's own route, at its place in the tree.
  const start = startRoute.update(place);
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([apps, start])]),
    history: createMemoryHistory({ initialEntries: ["/apps"] }),
    context: { core: connection },
    // As the app's router has them (app-routes.tsx).
    ...navigation(),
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
  await settled();
  return host;
};

/** The page as drawn: its skeleton, or its heading, whether it has its box, and the ideas' titles. */
const drawnState = (host: HTMLElement): string => {
  if (host.querySelector('[data-slot="app-shell-page-skeleton"]') !== null) {
    return "loading";
  }
  const heading = host.querySelector("h1")?.textContent ?? "nothing";
  const box = host.querySelector('[role="textbox"]') === null ? "" : " + box";
  const ideas = [
    ...host.querySelectorAll('[aria-label="Ideas to start from"] button'),
  ].map((each) => each.textContent);
  return `${heading}${box}${ideas.length === 0 ? "" : ` + ${ideas.join(", ")}`}`;
};

/** Time passing by `ms` on the router's clock, and all that follows it. */
const pass = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

/**
 * Each state the page is drawn in from the click on Build new app, through
 * `meanwhile`, on the router's clock alone (never a real wait), until the
 * page's least time on its skeleton has long passed (navigation.ts).
 */
const drawnFromClick = async (
  host: HTMLElement,
  meanwhile: () => Promise<void> = async () => {
    // Nothing happens meanwhile.
  }
): Promise<string[]> => {
  const drawn: string[] = [];
  const observer = new MutationObserver(() => {
    const state = drawnState(host);
    if (drawn.at(-1) !== state) {
      drawn.push(state);
    }
  });
  observer.observe(host, {
    childList: true,
    subtree: true,
    characterData: true,
  });
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  act(() => {
    host.querySelector("a")?.click();
  });
  await meanwhile();
  await pass(1000);
  vi.useRealTimers();
  await settled();
  observer.disconnect();
  return drawn;
};

describe("Make something, opened from a link", () => {
  afterEach(() => {
    act(() => {
      root?.unmount();
    });
    root = undefined;
    connection?.end("signed-out");
    connection = undefined;
    document.body.replaceChildren();
    Reflect.deleteProperty(document, "startViewTransition");
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("changes the page once the ideas are read, to its question, its box and its ideas in its first draw", async () => {
    const read = Promise.withResolvers<Blueprint[]>();
    const host = await shown(async () => await read.promise);

    const drawn = await drawnFromClick(host, async () => {
      // A tenth of a second without the ideas: the page stays as it was.
      await pass(100);
      await act(async () => {
        read.resolve([blueprint]);
        await read.promise;
      });
    });

    expect(drawn).toStrictEqual([
      "What do you want to get done? + box + Service desk",
    ]);
  });

  it("shows the page's skeleton when the ideas are slow to come, then the page with its ideas", async () => {
    const read = Promise.withResolvers<Blueprint[]>();
    const host = await shown(async () => await read.promise);

    const drawn = await drawnFromClick(host, async () => {
      // More than a quarter second without the ideas.
      await pass(300);
      await act(async () => {
        read.resolve([blueprint]);
        await read.promise;
      });
    });

    expect(drawn).toStrictEqual([
      "loading",
      "What do you want to get done? + box + Service desk",
    ]);
  });

  it("shows its question and its box, with no ideas and nothing about them, when the ideas couldn't be read", async () => {
    const host = await shown(async () => {
      await Promise.resolve();
      throw new Error("Not allowed.");
    });

    const drawn = await drawnFromClick(host);

    expect({
      drawn,
      said: host.textContent?.includes("didn't load"),
    }).toStrictEqual({
      drawn: ["What do you want to get done? + box"],
      said: false,
    });
  });
});
