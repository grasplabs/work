import { pageModuleFailed } from "@grasp-os/shared/page-limits";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
  lazyRouteComponent,
} from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";

import { restartOnLostModules } from "../src/app/lost-modules.ts";

// A route's code the seal split out, as TanStack Router loads a route's
// split page, failing to load (lost-modules.ts): its token expired, or
// the network failed. The ways it
// can go wrong, from its threat model: the router renders the page's
// error, or a blank page, in place of the one the person was on; the page
// restarts the frame while the person merely points at a link (a
// preload); it restarts it more than once; a module that loaded and threw
// is taken for one that didn't load, and its error hidden.

/** The App's modules' directory, as the frame's runtime reads it from its entry. */
const directory = "https://core.test/page-modules/scope/";

/** What a browser rejects an import of a module that didn't load with. */
const unloaded = (): TypeError =>
  new TypeError(
    `Failed to fetch dynamically imported module: ${directory}${"b".repeat(64)}.js?token=t`
  );

/** The catch the runtime keeps for every `import()` of a route's split code. */
const servedCatch = (): ((error: unknown) => Promise<never>) => {
  const found: unknown = Reflect.get(globalThis, Symbol.for(pageModuleFailed));
  if (typeof found !== "function") {
    throw new TypeError("The runtime keeps no catch for the App's imports.");
  }
  return async (error) => {
    await Reflect.apply(found, undefined, [error]);
    throw new Error("A module that didn't load settled.");
  };
};

/**
 * A router of `/` and `/other`, and of `/far` and `/farther`, whose pages
 * only an `import()` reaches, which rejects with `failure`, caught as the
 * seal writes it; how
 * often the frame asked to start again, and how many failures the catch
 * was handed.
 */
const frame = async (failure: () => Error) => {
  const seen = { restarts: 0, caught: 0 };
  const root = createRootRoute();
  const page = (path: string) =>
    createRoute({
      getParentRoute: () => root,
      path,
      component: () => null,
    });
  const split = (path: string) =>
    createRoute({
      getParentRoute: () => root,
      path,
      component: lazyRouteComponent(
        async () =>
          await Promise.reject(failure()).catch(async (error: unknown) => {
            seen.caught += 1;
            return await servedCatch()(error);
          })
      ),
    });
  const far = split("/far");
  const router = createRouter({
    routeTree: root.addChildren([
      page("/"),
      page("/other"),
      far,
      split("/farther"),
    ]),
    history: createMemoryHistory({ initialEntries: ["/"] }),
  });
  // As `RouterProvider` does once rendered: each location the history
  // moves to is loaded.
  router.history.subscribe(() => {
    void router.load();
  });
  restartOnLostModules(router, directory, () => {
    seen.restarts += 1;
  });
  await router.load();
  return { far, seen, router };
};

/** Waits, a task at a time, until `done`, or as long as the router could take. */
const until = async (done: () => boolean): Promise<void> => {
  for (let turn = 0; turn < 100 && !done(); turn += 1) {
    const task = Promise.withResolvers<null>();
    setTimeout(() => {
      task.resolve(null);
    }, 0);
    // oxlint-disable-next-line no-await-in-loop -- one task after another
    await task.promise;
  }
};

describe("an App module the frame loads only when imported", () => {
  it("keeps the page the person is on, and asks once to start the frame again, when a navigation's page doesn't load", async () => {
    const { seen, router } = await frame(unloaded);
    // As the runtime moves the router where the page's address went.
    router.history.push("/far");
    await until(() => seen.restarts > 0);
    router.history.push("/farther");
    await until(() => seen.caught > 1);
    expect({
      restarts: seen.restarts,
      caught: seen.caught,
      shown: router.state.matches.map(({ routeId }) => String(routeId)),
      failed: router.state.matches.some(({ status }) => status === "error"),
    }).toStrictEqual({
      restarts: 1,
      caught: 2,
      shown: ["__root__", "/"],
      failed: false,
    });
  });

  it("asks nothing when a link's preload doesn't load, nor as the router loads the same page again, and asks at the next navigation to another page", async () => {
    const { far, seen, router } = await frame(unloaded);
    // What a link's preload on intent loads of its route: its split page.
    void router.loadRouteChunk(far);
    await until(() => seen.caught > 0);
    const afterPreload = seen.restarts;
    // As the runtime does with each update of a preview, and as a page
    // that changes only its search does.
    await router.invalidate();
    router.history.push("/?tab=2");
    await until(() => router.state.resolvedLocation?.searchStr === "?tab=2");
    const samePage = seen.restarts;
    router.history.push("/other");
    await until(() => seen.restarts > 0);
    expect({
      afterPreload,
      samePage,
      afterNavigation: seen.restarts,
    }).toStrictEqual({ afterPreload: 0, samePage: 0, afterNavigation: 1 });
  });

  it("lets what a module that loaded threw through as it was, and asks nothing", async () => {
    const thrown = new Error("The page's own code threw.");
    const { seen } = await frame(() => thrown);
    await expect(servedCatch()(thrown)).rejects.toBe(thrown);
    expect(seen.restarts).toBe(0);
  });
});
