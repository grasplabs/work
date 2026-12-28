// @vitest-environment happy-dom
import type { ViewedApp } from "@grasp-os/shared/apps";
import type { Draft } from "@grasp-os/shared/drafts";
import { appIdSchema } from "@grasp-os/shared/ids";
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
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { GlobalChatProvider } from "../chat/global-chat.tsx";
import { CoreConnection } from "../core/core-connection.ts";
import { RouteError } from "../errors/route-error.tsx";
import {
  keepNoFailedPreload,
  navigation,
  readAheadFor,
} from "../navigation.ts";
import { Route as appRoute } from "../routes/_shell.apps.$app.tsx";
import { coreStandIn } from "../testing/test-core.ts";
import { AppWorkspace } from "./app-workspace.tsx";

// Opening an App one builds, from a link, through the App's own route as
// the app has it: the route reads the App and loads its workspace's code
// before the page changes, so the page it changes to is the workspace,
// never the page's loading view first. The change of address is what the
// page's fade (navigation.ts) is taken of: a loading view drawn there is
// what the fade lands on, and the workspace then pops in after it. Code
// that didn't come is never kept for the click, and the page says so with
// Try again, which loads it anew. The workspace opens on the live App
// while its draft changes nothing, as that is the App its builder and the
// team use, and stays on it for the visit. Someone who only uses the App
// gets the live App, and none of the workspace's code.

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

// The route's own code, which its component brings in a file of its own (the
// router plugin's code splitting): fetched while this file loads, before any
// hook or test runs, so none of the time one is given goes to it, however busy
// the machine is. The workspace's file is this file's own import.
await appRoute.options.component?.preload?.();

let root: Root | undefined;

/** The tab's connection, ended as its test ends. */
let connection: CoreConnection | undefined;

/** Stops noting the states the page is drawn in, as a test ends. */
let stopWatching: (() => void) | undefined;

const builder: Identity = {
  userId: "user-1",
  email: "user-1@acme.test",
  name: "Anna",
  role: "builder",
  teams: [],
  staff: false,
  expiresAt: "2026-12-31T09:00:00.000Z",
};

const invoices: ViewedApp = {
  id: appIdSchema.parse("invoice-desk"),
  name: "Invoices",
  description: "",
  owner: "user-1",
  responsible: "user-1",
  audience: null,
  process: null,
  blueprint: null,
  currentVersion: 1,
  liveLabel: "26.11.1",
  archived: false,
  link: null,
  createdAt: "2026-10-20T08:00:00.000Z",
  role: "builder",
};

/** The App's draft, changing `changed`. */
const draftOf = (changed: string[]): Draft => ({
  subject: { kind: "app", id: invoices.id },
  base: 1,
  changed,
  deleted: [],
  definitionChanged: false,
  revision: changed.length,
  updatedAt: changed.length === 0 ? null : "2026-10-20T08:00:00.000Z",
  updatedBy: changed.length === 0 ? null : "user-1",
});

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
 * Whether the page draws a control named `name`: "Publish" is the
 * workspace's alone, "Open full page" the live App's.
 */
const drawsControl = (host: HTMLElement, name: string): boolean =>
  [...host.querySelectorAll("a, button")].some(
    (each) => (each.getAttribute("aria-label") ?? each.textContent) === name
  );

/** Which version the workspace shows, as its switch says. */
const versionShown = (host: HTMLElement): string[] =>
  [
    ...host.querySelectorAll('[aria-label="App version"] [aria-pressed=true]'),
  ].map((each) => each.textContent);

/** Time passing by `ms` on the router's clock, and all that follows it. */
const pass = async (ms: number): Promise<void> => {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
};

// The router's clock, from before the pointer or the click, until the
// page's least time on its loading view has long passed: never a real
// wait (navigation.ts: links read ahead after 50 ms, a slow page shows
// its loading view after 250 ms, for at least 150 ms).
const onRoutersClock = (): void => {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
};
const offRoutersClock = async (): Promise<void> => {
  await pass(1000);
  vi.useRealTimers();
  await settled();
};

/** The App as core holds it. */
interface CoreHolds {
  /** The person's role in it. */
  role: ViewedApp["role"];
  /** Whether a version of it is live. */
  live: boolean;
  /** Its draft now. */
  draft: () => Draft;
}

/**
 * Core as the App's page reaches it: who is signed in, the App (with the
 * person's `role` in it), its contents and its draft answered, anything
 * else the page asks of it (the App's chat; its live page) not yet, so
 * the page shows as it does the moment it opens.
 */
const session = ({ role, live, draft }: CoreHolds): unknown => {
  const answers: Record<string, () => unknown> = {
    whoami: () => builder,
    "apps.get": () => ({
      ...invoices,
      role,
      ...(live ? {} : { currentVersion: null, liveLabel: null }),
    }),
    "apps.contents": () => ({ version: live ? 1 : null, pages: true }),
    "drafts.get": draft,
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
          return await Promise.resolve(answer());
        },
      }
    );
  return at([]);
};

/**
 * The workspace's code, not coming `failing` times before it does, and
 * how often it was asked for.
 */
const workspaceCode = (failing: number) => {
  const code = { failing, asked: 0 };
  const load = async (): Promise<{ AppWorkspace: typeof AppWorkspace }> => {
    code.asked += 1;
    await Promise.resolve();
    if (code.failing > 0) {
      code.failing -= 1;
      throw new Error("The workspace's code didn't come.");
    }
    return { AppWorkspace };
  };
  return { code, load };
};

/**
 * The App's address under a start page with a link to it, as the
 * sidebar's, with the app's router settings: the person's `role` in the
 * App, and its workspace's file as the shell hands it down
 * (`appWorkspace`, routes/_shell.tsx).
 */
const shown = async ({
  appWorkspace,
  role = "builder",
  live = true,
  draft = () => draftOf(["src/routes/index.tsx"]),
  env,
}: {
  appWorkspace: () => Promise<{ AppWorkspace: typeof AppWorkspace }>;
  /** The version the link names, if any. */
  env?: "draft" | "live";
} & Partial<CoreHolds>) => {
  connection = new CoreConnection({
    onSessionEnded: () => {
      // Nobody signs out here.
    },
    connect: () =>
      coreStandIn({
        authenticate: async () =>
          await Promise.resolve(session({ role, live, draft })),
      }).api,
    watchPage: () => {
      // The page never comes back to the tab here.
    },
  });
  const top = createRootRoute({ component: Outlet });
  const shell = createRoute({
    getParentRoute: () => top,
    id: "_shell",
    beforeLoad: () => ({ identity: builder, appWorkspace }),
    component: () => (
      <SidebarProvider>
        <GlobalChatProvider>
          <Outlet />
        </GlobalChatProvider>
      </SidebarProvider>
    ),
  });
  const start = createRoute({
    getParentRoute: () => shell,
    path: "/",
    component: () => (
      <Link params={{ app: "invoice-desk" }} search={{ env }} to="/apps/$app">
        Invoices
      </Link>
    ),
  });
  // SAFETY: a place in the tree, as routeTree.gen.ts gives each route.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const place = {
    id: "/apps/$app",
    path: "/apps/$app",
    getParentRoute: () => shell,
  } as never;
  // The App's own route, at its place in the tree.
  const app = appRoute.update(place);
  const router = createRouter({
    routeTree: top.addChildren([shell.addChildren([start, app])]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
    context: { core: connection },
    // As the app's router has them (app-routes.tsx).
    ...navigation(),
    defaultErrorComponent: RouteError,
  });
  readAheadFor(router, { staff: false });
  keepNoFailedPreload(router);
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
  const link = host.querySelector("a");
  if (link === null) {
    throw new TypeError("No link to the App");
  }
  // Each state the page is drawn in from here on: its loading view, or
  // else its heading.
  const drawn: string[] = [];
  const observer = new MutationObserver(() => {
    const state =
      host.querySelector('[data-slot="app-shell-page-skeleton"]') === null
        ? (host.querySelector("h1")?.textContent ?? "nothing")
        : "loading";
    if (drawn.at(-1) !== state) {
      drawn.push(state);
    }
  });
  observer.observe(host, { childList: true, subtree: true });
  stopWatching = () => {
    observer.disconnect();
  };
  return { host, link, drawn, router };
};

/** Closes the page shown, and the tab's connection with it. */
const leave = (): void => {
  stopWatching?.();
  stopWatching = undefined;
  act(() => {
    root?.unmount();
  });
  root = undefined;
  connection?.end("signed-out");
  connection = undefined;
  document.body.replaceChildren();
};

describe("opening an App", () => {
  beforeEach(() => {
    // Core, which takes a page's error reports.
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => await Promise.resolve(new Response(null)))
    );
  });

  afterEach(() => {
    leave();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("changes the page to the workspace itself, never to its loading view first", async () => {
    const { code, load } = workspaceCode(0);
    const { host, link, drawn } = await shown({ appWorkspace: load });
    onRoutersClock();
    act(() => {
      link.click();
    });
    await offRoutersClock();

    expect({
      drawn,
      asked: code.asked,
      publish: drawsControl(host, "Publish"),
    }).toStrictEqual({
      drawn: ["Invoices"],
      asked: 1,
      publish: true,
    });
  });

  it("loads the workspace's code again on the click after it didn't come as the link was pointed at, and shows the workspace at once", async () => {
    const { code, load } = workspaceCode(1);
    const { host, link, drawn } = await shown({ appWorkspace: load });
    onRoutersClock();
    act(() => {
      link.dispatchEvent(new MouseEvent("mouseover", { bubbles: true }));
    });
    // Past the router's delay before it reads ahead; the code doesn't come.
    await pass(100);
    act(() => {
      link.click();
    });
    await offRoutersClock();

    expect({
      drawn,
      asked: code.asked,
      publish: drawsControl(host, "Publish"),
    }).toStrictEqual({
      drawn: ["Invoices"],
      asked: 2,
      publish: true,
    });
  });

  it("says the page didn't load when the workspace's code didn't come as it opened, and Try again loads it", async () => {
    const { code, load } = workspaceCode(1);
    const { host, link, drawn } = await shown({ appWorkspace: load });
    onRoutersClock();
    act(() => {
      link.click();
    });
    await pass(1000);
    const tryAgain = [...host.querySelectorAll("button")].find((button) =>
      button.textContent.includes("Try again")
    );
    act(() => {
      tryAgain?.click();
    });
    await offRoutersClock();

    expect({
      drawn,
      asked: code.asked,
      publish: drawsControl(host, "Publish"),
    }).toStrictEqual({
      // The page's loading view while Try again reads it again.
      drawn: ["This page didn't load", "loading", "Invoices"],
      asked: 2,
      publish: true,
    });
  });

  it("opens on the live App while the draft changes nothing, on the draft where it does or nothing is live, and on what the address names before either", async () => {
    const unchanged = draftOf([]);
    const cases = {
      unchanged: { draft: () => unchanged },
      changed: {},
      unpublished: { live: false, draft: () => unchanged },
      namesDraft: { env: "draft", draft: () => unchanged },
      namesLive: { env: "live" },
      namesLiveUnpublished: { env: "live", live: false },
    } as const;
    const seen: Record<string, string[]> = {};
    for (const [name, holds] of Object.entries(cases)) {
      // oxlint-disable-next-line no-await-in-loop -- one visit after the other
      const { host, link } = await shown({
        appWorkspace: workspaceCode(0).load,
        ...holds,
      });
      onRoutersClock();
      act(() => {
        link.click();
      });
      // oxlint-disable-next-line no-await-in-loop -- see above
      await offRoutersClock();
      seen[name] = versionShown(host);
      leave();
    }

    expect(seen).toStrictEqual({
      unchanged: ["Live"],
      changed: ["Draft"],
      unpublished: ["Draft"],
      namesDraft: ["Draft"],
      namesLive: ["Live"],
      namesLiveUnpublished: ["Draft"],
    });
  });

  it("stays on the version it opened on once the draft changes and the page is read again, until the person switches", async () => {
    let draft = draftOf([]);
    const { host, link, router } = await shown({
      appWorkspace: workspaceCode(0).load,
      draft: () => draft,
    });
    onRoutersClock();
    act(() => {
      link.click();
    });
    await offRoutersClock();
    draft = draftOf(["src/routes/index.tsx"]);
    await act(async () => {
      await router.invalidate();
    });
    await settled();
    const readAgain = versionShown(host);
    const toDraft = [
      ...host.querySelectorAll<HTMLElement>(
        '[aria-label="App version"] button'
      ),
    ].find((each) => each.textContent === "Draft");
    await act(async () => {
      toDraft?.click();
      await Promise.resolve();
    });
    await settled();

    expect({ readAgain, switched: versionShown(host) }).toStrictEqual({
      readAgain: ["Live"],
      switched: ["Draft"],
    });
  });

  it("opens the live App for someone who only uses it, and loads none of the workspace", async () => {
    const { code, load } = workspaceCode(0);
    const { host, link, drawn } = await shown({
      appWorkspace: load,
      role: "user",
    });
    onRoutersClock();
    act(() => {
      link.click();
    });
    await offRoutersClock();

    expect({
      drawn,
      asked: code.asked,
      fullPage: drawsControl(host, "Open full page"),
      publish: drawsControl(host, "Publish"),
    }).toStrictEqual({
      drawn: ["Invoices"],
      asked: 0,
      fullPage: true,
      publish: false,
    });
  });
});
