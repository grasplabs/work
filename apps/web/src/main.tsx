import "./styles.css";
import { Button } from "@grasp-os/ui/components/button";
import { Text } from "@grasp-os/ui/components/text";
import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { i18n } from "@lingui/core";
import { I18nProvider, useLingui } from "@lingui/react";
import * as stylex from "@stylexjs/stylex";
import { createRouter, RouterProvider } from "@tanstack/react-router";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { CoreConnection } from "./core-connection.ts";
import { reportError, reportUncaughtErrors } from "./error-reports.ts";
import { NotFound } from "./frame/page-states.tsx";
import { UiWords } from "./frame/ui-words.tsx";
import { startI18n } from "./i18n.ts";
import { RouteError } from "./route-error.tsx";
import { routeTree } from "./routeTree.gen.ts";

// The tab's one connection to core, made once and handed to every route
// and every App frame. When the person's session ends, the frames stop and
// the page loads again: the shell finds
// nobody signed in, and sends them to sign in and back to where they were.
const core = new CoreConnection({
  onSessionEnded: () => {
    window.location.reload();
  },
});

// Every route shows a failure the same way, and reports a fault of the
// page's own to core (route-error.tsx), the root route included: the
// boundary around the whole app. What isn't there shows the same
// not-found, and each page under the shell its skeleton while it loads
// (frame/page-states.tsx).
const router = createRouter({
  routeTree,
  context: { core },
  // The page's card scrolls on its own (frame/app-frame.tsx), so a new
  // page starts at the top of it, not only of the window.
  scrollToTopSelectors: ['[data-slot="app-shell-page"]'],
  defaultErrorComponent: RouteError,
  defaultNotFoundComponent: () => <NotFound />,
});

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

// What the page throws and never catches, reported with the route's
// pattern (such as `/apps/$app`), never its URL, and the build: this
// module's file, the frontend's entry.
reportUncaughtErrors(
  () => router.state.matches.at(-1)?.fullPath,
  import.meta.url
);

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
const Routes = () => {
  const { i18n: current } = useLingui();
  return <RouterProvider key={current.locale} router={router} />;
};

const root = document.querySelector("#root");
if (!root) {
  throw new Error("Missing #root element");
}

const styles = stylex.create({
  // The one line and its button, in the middle of the window.
  noWords: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    gap: space["4"],
    minHeight: "100svh",
    padding: space["6"],
    textAlign: "center",
  },
});

/**
 * When not even English's words could be fetched (the connection dropped
 * as Grasp loaded), there is one thing left to say, and only English to
 * say it in.
 */
const NoWords = () => (
  <main {...stylex.props(styles.noWords)}>
    <Text color="muted" size="sm">
      Grasp could not load. Check your connection and try again.
    </Text>
    <Button
      onClick={() => {
        window.location.reload();
      }}
      variant="outline"
    >
      Try again
    </Button>
  </main>
);

/**
 * The language first, then the page: every message on it is looked up in
 * the language. A function, not a top-level `await`: a module that awaits
 * at its top level keeps the bundler from merging the modules it imports,
 * and the build split into hundreds of tiny files.
 */
const start = async (): Promise<void> => {
  fetchPagesCode();
  // The tab's connection opens now, beside the language and the pages'
  // code: the router would first ask for it once both are in.
  void (async () => {
    try {
      await core.api();
    } catch {
      // Whoever asks for core next waits for it, or is told why not.
    }
  })();
  let worded = true;
  try {
    await startI18n();
  } catch {
    worded = false;
  }

  // Switching language re-runs the loaders, so what they put into words
  // (such as a source's name) is said in the new one.
  i18n.on("change", () => {
    void router.invalidate();
  });

  // What no route's boundary caught, such as a fault in the router itself.
  createRoot(root, {
    onUncaughtError: (error) => {
      void reportError("render", error);
    },
  }).render(
    <StrictMode>
      {/* Lingui draws nothing until a language is active. */}
      {worded ? (
        <I18nProvider i18n={i18n}>
          <UiWords>
            <Routes />
          </UiWords>
        </I18nProvider>
      ) : (
        <NoWords />
      )}
    </StrictMode>
  );
};

void start();
