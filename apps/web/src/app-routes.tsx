import { i18n } from "@lingui/core";
import { useLingui } from "@lingui/react";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { useEffect } from "react";

import { CoreConnection } from "./core-connection.ts";
import { NotFound } from "./frame/page-states.tsx";
import { UiWords } from "./frame/ui-words.tsx";
import { keepNoFailedPreload, navigation, readAheadFor } from "./navigation.ts";
import { loadAnewOnNavigation } from "./newer-build.ts";
import { RouteError } from "./route-error.tsx";
import { routeTree } from "./routeTree.gen.ts";

// The whole app: every route, loaded by main.tsx at every address but the
// interviews' page and what is under it (lean-pages.ts `routesAt`).

// The tab's one connection to core, made once and handed to every route
// and every App frame. When the person's session ends, the frames stop,
// the Apps' addresses forget what they kept, and the page loads again
// (core-connection.ts `#leave`): the shell finds nobody signed
// in, and sends them to sign in and back to where they were.
// Whether the company's onboarding is behind it is asked as it opens only
// where the page the tab opened on asks it at once (the shell's pages, the
// wait and the interviews' page alone): every call of Grasp's staff is in
// the client's audit log.
const core = new CoreConnection({
  asksOnboarding: () =>
    // oxlint-disable-next-line no-use-before-define -- asked as the connection opens, once the router is made
    router
      .matchRoutes(window.location.pathname)
      .some(
        ({ routeId }) =>
          routeId === "/_shell" ||
          routeId === "/waiting" ||
          routeId === "/onboarding/interviews"
      ),
});

// On a dev stack, a tab can ask for demo memories (brain/memories-demo.ts).
// Vite makes `import.meta.env.DEV` false in every build, so the branch is
// dropped, and its import with it, before the build follows what it
// imports: no build has the module. Its calls wait for it here, so none
// reaches core's Brain before it is loaded.
if (
  import.meta.env.DEV &&
  window.localStorage.getItem("grasp:memories-demo") === "on"
) {
  const demo = import("./brain/memories-demo.ts");
  const real = core.withSession.bind(core);
  core.withSession = async (run, ...rest) => {
    const { withDemo } = await demo;
    return await real(async (session) => await run(withDemo(session)), ...rest);
  };
}

// Every route shows a failure the same way, and reports a fault of the
// page's own to core (route-error.tsx), the root route included: the
// boundary around the whole app. What isn't there shows the same
// not-found, and each page under the shell its skeleton while it loads
// (frame/page-states.tsx). Pages are read as a link is pointed at, once
// the shell knows who is signed in (`readAhead`), and a slow one shows its
// skeleton soon (navigation.ts).
const router = createRouter({
  routeTree,
  context: {
    core,
    readAhead: (identity) => {
      readAheadFor(router, identity);
    },
  },
  ...navigation(),
  // The page's card scrolls on its own (frame/app-frame.tsx), so a new
  // page starts at the top of it, not only of the window.
  scrollToTopSelectors: ['[data-slot="app-shell-page"]'],
  defaultErrorComponent: RouteError,
  defaultNotFoundComponent: () => <NotFound />,
});

/**
 * The pattern of the route the page is on (such as `/apps/$app`), never
 * its URL: what main.tsx reports an uncaught error with.
 */
keepNoFailedPreload(router);
// Once another build of Grasp is live, the next page the person goes to
// is loaded anew from it, once (newer-build.ts): the first check of
// leaving, so the browser asks where a page holds what would be lost, and
// it is checked as the navigation starts, before anything else runs.
loadAnewOnNavigation(router.history);

export const routePattern = (): string | undefined =>
  router.state.matches.at(-1)?.fullPath;

/**
 * Asks for the code of the pages the address opens, at once. The router
 * asks for a page's code only once the routes above it are through their
 * `beforeLoad`, which for every page of the shell waits for core to say
 * who is signed in; which code an address needs is known without it. A
 * file that fails here is the router's to ask for again, and to say so.
 */
const fetchPagesCode = (): void => {
  for (const { routeId } of router.matchRoutes(window.location.pathname)) {
    void (async () => {
      try {
        await router.loadRouteChunk(router.routesById[routeId]);
      } catch {
        // Asked for again as the page loads.
      }
    })();
  }
};

// As soon as this module runs, while main.tsx still waits for the
// language: the pages' code, and the tab's connection to core, which the
// router would first ask for once both are in.
fetchPagesCode();
void (async () => {
  try {
    await core.api();
  } catch {
    // Whoever asks for core next waits for it, or is told why not.
  }
})();

declare module "@tanstack/react-router" {
  interface Register {
    router: typeof router;
  }
}

/**
 * The routes, mounted afresh in each language. The React Compiler caches
 * what a component computed from its props, and a label read with
 * `i18n._()` changes with the language, not with the props: without the
 * remount it would stay in the old language until the page reloads.
 */
export const Routes = () => {
  const { i18n: current } = useLingui();
  // Switching language re-runs the loaders, so what they put into words
  // (such as a source's name) is said in the new one. From the first
  // render on: the language the page started in is active by then. Not
  // the rest of a catalog joining its lean part (page-parts.ts), which
  // changes no word.
  useEffect(() => {
    let spoken = i18n.locale;
    return i18n.on("change", () => {
      if (i18n.locale !== spoken) {
        spoken = i18n.locale;
        void router.invalidate();
      }
    });
  }, []);
  return (
    <UiWords>
      <RouterProvider key={current.locale} router={router} />
    </UiWords>
  );
};
