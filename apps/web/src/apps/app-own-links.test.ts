import { readFileSync } from "node:fs";

import { appLinkSchema, reservedAppLinks } from "@grasp-os/shared/apps";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";

import { suggestedLink } from "./app-own-link.tsx";

// An App's link is tried only where no page is (`routes/_shell.$.tsx`), and
// shared's `reservedAppLinks` keeps links off every page's first part, so a
// page added later can't be taken by a link set before it. Asked of every
// page's address as the router has it: the full paths of the route tree the
// router plugin generates (routeTree.gen.ts, which CI holds to the routes),
// read as written rather than imported, as importing it loads the whole app.

/** Every page's address, from the route tree's `FileRoutesByFullPath`. */
const fullPaths = [
  ...(
    /^export interface FileRoutesByFullPath \{\n(?<body>[^}]*)^\}/mu.exec(
      readFileSync(new URL("../routeTree.gen.ts", import.meta.url), "utf-8")
    )?.groups?.body ?? ""
  ).matchAll(/^ {2}'(?<path>[^']+)':/gmu),
].map((match) => match.groups?.path ?? "");

/**
 * A router of every page's address, each a route of its own: it opens an
 * address where the app's router would, as nesting adds nothing to a path.
 */
const top = createRootRoute();
const router = createRouter({
  routeTree: top.addChildren(
    fullPaths.map((path) => createRoute({ getParentRoute: () => top, path }))
  ),
  history: createMemoryHistory(),
});

/** The address of the page the router opens for `path`. */
const pageAt = (path: string): string | undefined =>
  router.matchRoutes(path).at(-1)?.fullPath;

/** Where the router tries an App's link (`routes/_shell.$.tsx`). */
const appLinkPage = "/$";

describe("App links", () => {
  it("are kept off the first part of every page's address", () => {
    const parts = new Set(
      fullPaths
        .map((path) => path.split("/")[1] ?? "")
        .filter((part) => part !== "" && !part.startsWith("$"))
    );

    expect({
      read: parts.size > 10,
      unreserved: [...parts].filter((part) => !reservedAppLinks.has(part)),
    }).toStrictEqual({ read: true, unreserved: [] });
  });

  it("are suggested from an App's name, in a form core takes, and open the App where no page is", () => {
    const suggested = [
      "Sales pipeline",
      "  Ärger & Co. — Q3!  ",
      "x".repeat(80),
    ].map(suggestedLink);

    expect({
      suggested: suggested.slice(0, 2),
      valid: suggested.map((link) => appLinkSchema.safeParse(link).success),
      opened: suggested.map((link) => pageAt(`/${link}`)),
    }).toStrictEqual({
      suggested: ["sales-pipeline", "arger-co-q3"],
      valid: [true, true, true],
      opened: [appLinkPage, appLinkPage, appLinkPage],
    });
  });
});
