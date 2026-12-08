import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import { createRouter } from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";
import { z } from "zod";

import { CoreConnection } from "../core-connection.ts";
import { routeTree } from "../routeTree.gen.ts";

// Which pages show the app's empty frame before they draw (index.html's
// #outline): the head script (theme.js) says it from the address alone,
// before any of the app's code. Every page the route tree draws in the
// frame shows it, and no other: the shell's pages, and a decision, which
// draws its own frame for someone signed in (routes/decisions.$decision.tsx).

const headScript = readFileSync(
  new URL("../theme.js", import.meta.url),
  "utf-8"
);

/**
 * The head script run for the page at `pathname`, with the browser's
 * storage (nothing kept, by default) and its colour scheme: what it marks
 * on the page's root, and whether it made the page dark.
 */
const headScriptAt = (
  pathname: string,
  {
    storage = { getItem: () => null },
    systemDark = false,
  }: {
    storage?: { getItem: (key: string) => string | null };
    systemDark?: boolean;
  } = {}
) => {
  const dataset: Record<string, string> = {};
  let dark = false;
  runInNewContext(headScript, {
    localStorage: storage,
    location: { pathname, search: "" },
    matchMedia: () => Object.assign(new EventTarget(), { matches: systemDark }),
    document: Object.assign(new EventTarget(), {
      documentElement: {
        dataset,
        classList: {
          toggle: (name: string, on: boolean) => {
            dark = name === "dark" ? on : dark;
            return on;
          },
        },
      },
    }),
    addEventListener: () => {},
  });
  return { dataset, dark };
};

/** Whether the head script marks the page at `pathname` as drawn outside the frame. */
const frameless = (pathname: string): boolean =>
  headScriptAt(pathname).dataset.frameless !== undefined;

/** An address the route answers, its parameters filled in. */
const addressOf = (fullPath: string): string =>
  fullPath
    .split("/")
    .map((part) => {
      if (part === "$") {
        return "some/where";
      }
      return part.startsWith("$") ? "abc" : part;
    })
    .join("/") || "/";

describe("the pages that show the app's empty frame first", () => {
  it("are exactly those the route tree draws in the frame", () => {
    // The router places each route: its address, and by its id the routes
    // above it. Made, it connects to nothing.
    const { routesById } = createRouter({
      routeTree,
      context: {
        core: new CoreConnection({ onSessionEnded: () => {} }),
        appWorkspace: async () => await import("../apps/app-workspace.tsx"),
      },
    });
    const pages = z
      .array(z.object({ id: z.string(), fullPath: z.string() }))
      .parse(Object.values(routesById))
      .filter(({ id }) => id !== "__root__")
      .map(({ id, fullPath }) => ({
        address: addressOf(fullPath),
        framed:
          id === "/_shell" ||
          id.startsWith("/_shell/") ||
          id === "/decisions/$decision",
      }));
    expect(pages.length).toBeGreaterThan(40);
    expect(
      pages.map(({ address }) => ({ address, framed: !frameless(address) }))
    ).toStrictEqual(pages);
  });

  it("reads an address as the router does, whatever its case or trailing slash", () => {
    const addresses = [
      "/Sign-In/",
      "/SETUP",
      "/interview//",
      "/apps/abc/Full",
      "/apps/abc/draft/some/where/",
      // An App called "full": its settings are in the frame.
      "/apps/full/settings",
      // No such page: the shell's own not-found, in the frame.
      "/no/such/page",
      "/",
    ];
    expect(
      Object.fromEntries(addresses.map((each) => [each, frameless(each)]))
    ).toStrictEqual({
      "/Sign-In/": true,
      "/SETUP": true,
      "/interview//": true,
      "/apps/abc/Full": true,
      "/apps/abc/draft/some/where/": true,
      "/apps/full/settings": false,
      "/no/such/page": false,
      "/": false,
    });
  });

  it("are the same with the browser's storage blocked, the theme then following the system", () => {
    // A browser that refuses the site's storage throws on every read.
    const blocked = {
      getItem: (): string | null => {
        throw new DOMException("The operation is insecure.", "SecurityError");
      },
    };
    const at = (pathname: string) => {
      const { dataset, dark } = headScriptAt(pathname, {
        storage: blocked,
        systemDark: true,
      });
      return {
        frameless: dataset.frameless !== undefined,
        mode: dataset.mode,
        theme: dataset.theme,
        dark,
      };
    };
    expect([at("/"), at("/setup")]).toStrictEqual([
      { frameless: false, mode: "system", theme: "evergreen", dark: true },
      { frameless: true, mode: "system", theme: "evergreen", dark: true },
    ]);
  });
});
