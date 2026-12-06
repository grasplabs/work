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

/** The route tree the router plugin generates, as written. */
const routeTree = readFileSync(
  new URL("../routeTree.gen.ts", import.meta.url),
  "utf-8"
);

/**
 * The keys of the route tree's interface `name`, one a line (the root's
 * own, unquoted, left out), and every other line of it that isn't one:
 * a format the generator changes is then a line read as none, never one
 * skipped.
 */
const keysOf = (name: string): { keys: string[]; unread: string[] } => {
  const body =
    new RegExp(`^export interface ${name} \\{\\n(?<body>[^}]*)^\\}`, "mu").exec(
      routeTree
    )?.groups?.body ?? "";
  const lines = body
    .split("\n")
    .filter((line) => line.trim() !== "" && !line.startsWith("  __root__:"));
  const read = lines.map(
    (line) => /^ {2}'(?<key>[^']+)': typeof \w+$/u.exec(line)?.groups?.key
  );
  return {
    keys: read.filter((key) => key !== undefined),
    unread: lines.filter((_, at) => read[at] === undefined),
  };
};

/** Every page's address, from the route tree's `FileRoutesByFullPath`. */
const byFullPath = keysOf("FileRoutesByFullPath");
const fullPaths = byFullPath.keys;

/** Every route's id, from the route tree's `FileRoutesById`. */
const byId = keysOf("FileRoutesById");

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
      unread: [...byFullPath.unread, ...byId.unread],
      unreserved: [...parts].filter((part) => !reservedAppLinks.has(part)),
    }).toStrictEqual({ read: true, unread: [], unreserved: [] });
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
      // The page at "/$" is the shell's catch-all, not one of the root's.
      shellCatchAll: byId.keys.includes("/_shell/$"),
    }).toStrictEqual({
      suggested: ["sales-pipeline", "arger-co-q3"],
      valid: [true, true, true],
      opened: [appLinkPage, appLinkPage, appLinkPage],
      shellCatchAll: true,
    });
  });
});
