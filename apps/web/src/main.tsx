import "./styles.css";
import { i18n } from "@lingui/core";
import { I18nProvider } from "@lingui/react";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";

import { runsEntry } from "./core/newer-build.ts";
import { reportError, reportUncaughtErrors } from "./errors/error-reports.ts";
import { NoWords } from "./errors/load-failed.tsx";
import { startI18n } from "./i18n.ts";
import { partAt, routesAt } from "./lean-pages.ts";
import { loadStartStyles } from "./page-parts.ts";

// The one file every page loads: it asks for the page's routes at once,
// alongside its language. At the interviews' page that is the interview
// alone (interview-routes.tsx), so the people who take one wait for
// nothing of the app they never see; everywhere else, the whole app
// (app-routes.tsx). What fails to arrive is said as words that do not.
// The app's routes ask for the address's page code and open core's
// connection as soon as they run, before the language is in.
//
// It defines no component of its own: the dev server would then run it
// again in the page it started, as a change reaches it, and the page would
// show twice, one under the other (main.test.ts).

// What the page throws and never catches, reported with the route's
// pattern once the routes are in, never its URL, and the build: this
// module's file, the frontend's entry, not the chunk of routes it loads.
// The same build is what a newer one live is told from (core/newer-build.ts).
let routePattern: (() => string | undefined) | undefined;
reportUncaughtErrors(() => routePattern?.(), import.meta.url);
runsEntry(import.meta.url);

const loadRoutes = async () => {
  try {
    const loaded =
      routesAt(window.location.pathname) === "interview"
        ? await import("./interview-routes.tsx")
        : await import("./app-routes.tsx");
    ({ routePattern } = loaded);
    return loaded;
  } catch {
    return null;
  }
};
const routes = loadRoutes();

const root = document.querySelector("#root");
if (!root) {
  throw new Error("Missing #root element");
}

/**
 * The language first, then the page: every message on it is looked up in
 * the language. A lean page (lean-pages.ts) loads only its part of the
 * catalog, and its stylesheet, here; any other, the whole of both as the
 * root route loads (page-parts.ts). A function, not a top-level `await`: a module that awaits
 * at its top level keeps the bundler from merging the modules it imports,
 * and the build split into hundreds of tiny files.
 */
const start = async (): Promise<void> => {
  const part = partAt(window.location.pathname);
  let worded = true;
  try {
    await Promise.all([startI18n(part), loadStartStyles(part)]);
  } catch {
    worded = false;
  }
  const loaded = await routes;

  // What no route's boundary caught, such as a fault in the router itself.
  createRoot(root, {
    onUncaughtError: (error) => {
      void reportError("render", error);
    },
  }).render(
    <StrictMode>
      {/* Lingui draws nothing until a language is active. */}
      {worded && loaded !== null ? (
        <I18nProvider i18n={i18n}>
          <loaded.Routes />
        </I18nProvider>
      ) : (
        <NoWords />
      )}
    </StrictMode>
  );
};

void start();
