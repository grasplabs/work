import {
  pageFrameMounted,
  pageFrameNoCookie,
} from "@grasp-os/shared/page-limits";
/**
 * What runs an App's pages inside its sandboxed frame, as one single
 * page app: it connects to its App at the App's own address (frame-link.ts)
 * and to the page around the frame over the `MessagePort` the page hands
 * it, routes the App's file routes with TanStack Router, keeps the
 * router's location and the page's address in step, follows the page's
 * theme and reports the pages' errors. The frame's own document (served
 * by core) loads this module first; App code never imports it.
 *
 * The frame is a sandbox at the App's own address, with no network but
 * that address, which answers only for its own App and for the person its
 * cookie names: the pages' only way to their App's server. The page is
 * asked only for what is its alone (page-bridge.ts).
 */
import type { PageMounted, PageProblem } from "@grasp-os/shared/pages";
import {
  createMemoryHistory,
  createRouter,
  RouterProvider,
} from "@tanstack/react-router";
import type {
  AnyRoute,
  AnyRouter,
  RouterHistory,
} from "@tanstack/react-router";
import type { RpcStub } from "capnweb";
import { createElement, useEffect } from "react";
import type { ReactNode } from "react";
import { createRoot } from "react-dom/client";

import { clientInternals, GraspClient } from "../client/client-core.ts";
import { GraspError } from "../client/client-error.ts";
import { GraspProvider } from "../react/provider.ts";
import { frameLink, frameTransport } from "./frame-link.ts";
import { bridge, connectBridge } from "./page-bridge.ts";
import type { PageBridge } from "./page-bridge.ts";
import {
  beyondPreview,
  describe,
  fallbackOf,
  isPreviewOutdated,
  PageBoundary,
  report,
  reportProblems,
  reportTo,
} from "./page-problems.ts";
import { notLoaded } from "./preview-updates.ts";

/**
 * What a preview's runtime (preview-runtime.ts) hooks into: once the
 * pages' modules evaluated, before they first render; each error React
 * met rendering them, caught by a boundary or not; and once they first
 * rendered, into `root`, with the page's bridge, the router, whose routes
 * an update replaces, and `again`, which follows every live query again
 * once the draft's new code runs. A preview's frame (`preview`) tells
 * the page of its problems too.
 */
export interface PageHooks {
  preview?: true;
  /**
   * An App's card picture's frame: its reads answered by the page with
   * made-up samples (`PageBridge.sample`), nothing asked of its App.
   */
  pictured?: true;
  loaded?: () => void;
  renderFailed?: () => void;
  mounted?: (
    page: RpcStub<PageBridge>,
    root: HTMLElement,
    router: AnyRouter,
    again: () => void
  ) => void;
}

/** What a route tree's module exports: TanStack's generated `routeTree`. */
const routeTreeOf = (module: unknown): AnyRoute | undefined => {
  const tree: unknown =
    typeof module === "object" && module !== null
      ? Reflect.get(module, "routeTree")
      : undefined;
  if (typeof tree !== "object" || tree === null) {
    return undefined;
  }
  // SAFETY: the generated module's `routeTree`, a root route TanStack's
  // `createRootRoute` made; anything else fails the router as it builds.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  return tree as AnyRoute;
};

/**
 * The release's functions a route tree's module hands on beside its
 * routes (the compiler's `withFunctions`), as data the client reads; none
 * for a build without references.
 */
const functionsOf = (module: unknown): unknown =>
  typeof module === "object" && module !== null
    ? Reflect.get(module, "functions")
    : undefined;

/** The client each router's pages read through (`runPage`). */
const clients = new WeakMap<AnyRouter, GraspClient>();

/**
 * Routes `router` by the route tree `module` exports, as TanStack's own
 * hot updates do: its routes are rebuilt, and what is shown is matched
 * again, its client given the functions the module hands on. False for a
 * module with no route tree.
 */
export const routeBy = (router: AnyRouter, module: unknown): boolean => {
  const routeTree = routeTreeOf(module);
  if (routeTree === undefined) {
    return false;
  }
  const client = clients.get(router);
  if (client !== undefined) {
    clientInternals(client).useFunctions(functionsOf(module));
  }
  router.update({ ...router.options, routeTree });
  void router.invalidate();
  return true;
};

/**
 * Which start of the frame this is, as the page handed it over with the
 * pages: the frame's load, the hash of the code and the page's name for
 * this start, which the runtime only says back (`pageFrameMounted`), and
 * the page's own origin, the only one it says them to (`host`).
 */
export type PageStart = Omit<PageMounted, "type"> & { host: string };

/**
 * Renders nothing; tells the page the page has rendered for the first
 * time. An effect runs once React has put the first render on the page,
 * so a page that fails or never finishes its first render says nothing,
 * and the page gives up on it.
 *
 * This only tells the page a start that worked from one that didn't. The
 * page's own code runs in this same frame and could post the same
 * message; the page gives a mounted page nothing it wouldn't otherwise.
 */
const Mounted = ({
  start,
  onMounted,
}: {
  start: PageStart;
  onMounted?: () => void;
}) => {
  useEffect(() => {
    const { host, ...said } = start;
    parent.postMessage({ type: pageFrameMounted, ...said }, host);
    onMounted?.();
  }, [start, onMounted]);
  return null;
};

/**
 * Tells the page when the frame's own App's address refuses its page's
 * module, `entry`, for want of the frame's cookie: the browser kept none,
 * as one set to block every cookie from other sites does, which the page
 * then says in words of its own (`pageFrameNoCookie`); whether it did.
 * Anything else that stopped the page is said as it is.
 */
const saidNoCookie = async (
  entry: string,
  start: PageStart
): Promise<boolean> => {
  try {
    const asked = await fetch(entry, { method: "HEAD" });
    if (asked.status === 403) {
      parent.postMessage(
        { type: pageFrameNoCookie, load: start.load },
        start.host
      );
      return true;
    }
  } catch {
    // Not reached: the page is said to have stopped as it is.
  }
  return false;
};

/** What the router's history tells its subscribers. */
type SubscriberArgs = Parameters<Parameters<RouterHistory["subscribe"]>[0]>[0];

/**
 * Keeps the router and the page's address in step: each entry the router
 * makes, the page carries in its address (a new entry for a push, the
 * current one otherwise); each change of the page's address it didn't ask
 * for, the router goes to, in place of its current entry. A location it
 * is at already goes nowhere, so neither echoes the other.
 */
const syncLocation = async (
  history: RouterHistory,
  page: RpcStub<PageBridge>,
  here: { href: string }
): Promise<void> => {
  history.subscribe(({ location, action }: SubscriberArgs) => {
    here.href = location.href;
    void page.navigated(location.href, action.type === "PUSH");
  });
  await page.follow((href) => {
    if (href !== history.location.href) {
      history.replace(href);
    }
  });
};

/**
 * Runs the App's pages from their route tree's module `entry` (a name
 * in the frame's import map), connected to their App at its own address
 * with core's mark of the build its document runs (`build`, none for a
 * build that calls nothing: frame-link.ts), and to the page through
 * `port`, at the location the
 * page carries, and tells the page once they have rendered for the
 * first time, as the `start` the page named. A preview's runtime hooks
 * into it (`hooks`): it registers the pages' components with Fast
 * Refresh once their modules have evaluated, and takes the draft's
 * updates once they have rendered (preview-runtime.ts).
 */
export const runPage = async (
  port: MessagePort,
  entry: string,
  start: PageStart,
  build: string | undefined,
  hooks: PageHooks = {}
): Promise<void> => {
  const page = connectBridge(port);
  const link = frameLink(build, bridge);
  // Where in the App the pages are, which a problem's report names.
  const here = { href: "/" };
  reportTo((problem) => {
    if (hooks.preview === undefined) {
      link.report(problem, here.href);
      return;
    }
    void (async () => {
      try {
        link.report(problem, here.href, await page.reported(problem.kind));
      } catch {
        // The page went away: nothing to check any more.
      }
    })();
  });
  reportProblems(entry, hooks.preview === true);
  // Connected while the pages' modules load, so their first call waits on
  // neither: one that fails here is made again by that call. A card
  // picture's frame calls nothing of its App's.
  if (hooks.pictured === undefined) {
    void (async () => {
      try {
        await link.live();
      } catch {
        // The first call connects again, and hears why.
      }
    })();
  }
  const root = document.createElement("div");
  document.body.append(root);
  try {
    await page.theme((theme) => {
      document.documentElement.classList.toggle("dark", theme === "dark");
    });
    // Where the page's address says the App is: asked for before the
    // routes load, so the first render is of that route.
    const location = await page.location();
    here.href = location;
    const module: unknown = await import(entry);
    const routeTree = routeTreeOf(module);
    if (routeTree === undefined) {
      throw new Error(`${entry} has no route tree to route by.`);
    }
    hooks.loaded?.();
    // One client for the App session this frame runs, over its own link
    // to its App: every page in it reads through the same queries and
    // submissions, and none makes its own.
    const client = new GraspClient(
      frameTransport(link, bridge, {
        ...(hooks.pictured === undefined
          ? {}
          : {
              sample: async (request: string) => await page.sample(request),
            }),
        called: (call) => {
          void (async () => {
            try {
              await page.called(call);
            } catch {
              // The page went away.
            }
          })();
        },
      }),
      functionsOf(module)
    );
    // An editable preview has a build mark and can ask Grasp's page to
    // open a fresh frame when its build goes out of date; read-only
    // previews (`build === undefined`) and live pages retry in place.
    const canReopen =
      hooks.preview === true &&
      hooks.pictured === undefined &&
      build !== undefined;
    const reopen = (): void => {
      void (async () => {
        try {
          await page.reopen();
        } catch {
          // The page went away.
        }
      })();
    };
    if (canReopen) {
      clientInternals(client).onRetryOutdated(reopen);
    }
    const retry = (error?: unknown): boolean => {
      if (canReopen && isPreviewOutdated(error)) {
        reopen();
        return true;
      }
      clientInternals(client).retryFailed();
      return false;
    };
    // The frame has no address of its own to route by: a sandbox's is
    // core's document, so the router keeps its own in memory, in step
    // with the page's (`syncLocation`).
    const history = createMemoryHistory({ initialEntries: [location] });
    const router = createRouter({
      routeTree,
      history,
      defaultErrorComponent: ({ error, reset }): ReactNode =>
        fallbackOf(error, () => {
          if (!retry(error)) {
            reset();
          }
        }),
    });
    clients.set(router, client);
    await syncLocation(history, page, here);
    await router.load();
    const { mounted } = hooks;
    // A module of the frame the browser couldn't load is no error of the
    // App's code (`notLoaded`): its builders' error log hears nothing of it.
    const directory = new URL("./", entry).href;
    // A preview whose pages can't show what it doesn't reach rendered as
    // they would: no update is taken back for it, and no check fails.
    const failedRender = (error: unknown): PageProblem["kind"] => {
      if (hooks.preview === true && beyondPreview(error)) {
        return "warning";
      }
      hooks.renderFailed?.();
      return "error";
    };
    createRoot(root, {
      onUncaughtError: (error) => {
        const kind = failedRender(error);
        if (!notLoaded(error, directory)) {
          report({ kind, ...describe(error) });
        }
      },
      // What a boundary caught: of a structured SDK error only its code
      // and request ID, never the domain message it may carry.
      onCaughtError: (error) => {
        const kind = failedRender(error);
        if (notLoaded(error, directory)) {
          return;
        }
        report({
          kind,
          ...(error instanceof GraspError
            ? {
                message: `${error.code}${error.requestId === null ? "" : ` (request ${error.requestId})`}`,
              }
            : describe(error)),
        });
      },
    }).render(
      createElement(
        GraspProvider,
        { client },
        // Inside the boundary: an App whose first render throws replaces
        // `Mounted` with the fallback too, so the page never hears that a
        // start which didn't work did.
        createElement(
          PageBoundary,
          { retry },
          createElement(RouterProvider, { router }),
          createElement(Mounted, {
            start,
            ...(mounted === undefined
              ? {}
              : {
                  onMounted: () => {
                    mounted(page, root, router, link.again);
                  },
                }),
          })
        )
      )
    );
  } catch (error) {
    // A browser that keeps no cookie of the App's address is no error of
    // the App's (its import fails as one not loaded does, so it is asked
    // first), nor is a module it couldn't load: its builders' error log
    // hears nothing of either.
    if (
      !(await saidNoCookie(entry, start)) &&
      !notLoaded(error, new URL("./", entry).href)
    ) {
      report({ kind: "error", ...describe(error) });
    }
  }
};
