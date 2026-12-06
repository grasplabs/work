import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";

import type { Identity } from "@grasp-os/shared/rpc";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";

import { expectSignedIn, forgetSignedIn, keepSignedIn } from "./signed-in.ts";

// The first paint of a page, before the app runs: theme.js chooses the
// shell index.html paints (styles.css) from the page's address and what
// this browser last knew of who is signed in, which the app keeps
// (signed-in.ts). Tests run in Node: a browser here is its storage, its
// clock, the address and the document's root.

const themeScript = readFileSync(new URL("theme.js", import.meta.url), "utf-8");
const routeTree = readFileSync(
  new URL("routeTree.gen.ts", import.meta.url),
  "utf-8"
);

const now = Date.parse("2026-12-06T09:00:00Z");
const hour = 60 * 60 * 1000;

const member = (expiresInMs: number): Identity => ({
  userId: "ada",
  email: "ada@acme.test",
  name: "Ada",
  role: "user",
  teams: [],
  staff: false,
  expiresAt: new Date(now + expiresInMs).toISOString(),
});

let kept = new Map<string, string>();

/** Whether the route `id` is drawn in the product's frame. */
const framed = (id: string): boolean =>
  id.startsWith("/_shell") || id.startsWith("/decisions/");

/** The shell the page at `pathname` paints first, and its sidebar. */
const firstPaint = (pathname: string) => {
  const dataset: Record<string, string> = {};
  runInNewContext(themeScript, {
    localStorage,
    location: { pathname },
    matchMedia: () => Object.assign(new EventTarget(), { matches: false }),
    document: Object.assign(new EventTarget(), {
      documentElement: { dataset, classList: { toggle: () => true } },
    }),
    addEventListener: () => {},
    Date,
  });
  return { shell: dataset.shell ?? "own", sidebar: dataset.shellSidebar };
};

describe("the first paint", () => {
  beforeEach(() => {
    kept = new Map();
    vi.useFakeTimers({ now, toFake: ["Date"] });
    vi.stubGlobal("localStorage", {
      getItem: (key: string) => kept.get(key) ?? null,
      setItem: (key: string, value: string) => {
        kept.set(key, value);
      },
      removeItem: (key: string) => {
        kept.delete(key);
      },
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it("is the frame while a member is signed in here, until their session ends", () => {
    keepSignedIn(member(2 * hour));
    expect(firstPaint("/").shell).toBe("frame");
    expect(firstPaint("/settings/members/").shell).toBe("frame");
    vi.setSystemTime(now + 2 * hour);
    expect(firstPaint("/").shell).toBe("sign-in");
  });

  it("is the sign-in page's night for whoever isn't signed in here", () => {
    expect(firstPaint("/").shell).toBe("sign-in");
    keepSignedIn();
    expect(firstPaint("/brain").shell).toBe("sign-in");
    keepSignedIn({ ...member(hour), guest: true });
    expect(firstPaint("/").shell).toBe("sign-in");
  });

  it("is the sign-in page's night on the sign-in page, signed in or not", () => {
    keepSignedIn(member(hour));
    expect(firstPaint("/sign-in").shell).toBe("sign-in");
  });

  it("expects the frame on coming back from signing in", () => {
    expectSignedIn();
    expect(firstPaint("/").shell).toBe("frame");
  });

  it("is the sign-in page's night once the session ended", () => {
    keepSignedIn(member(hour));
    forgetSignedIn();
    expect(firstPaint("/").shell).toBe("sign-in");
  });

  it("shows the sidebar folded as the person left it", () => {
    keepSignedIn(member(hour));
    expect(firstPaint("/").sidebar).toBeUndefined();
    kept.set("grasp.sidebar", "false");
    expect(firstPaint("/").sidebar).toBe("folded");
  });

  it("is the frame exactly at the pages drawn in it", () => {
    // Every route of the app (routeTree.gen.ts), at an address of its own:
    // the shell's pages and a decision are drawn in the frame
    // (routes/_shell.tsx, routes/decisions.$decision.tsx), and paint it
    // first; the sign-in page paints its night; every other page its own
    // ground.
    keepSignedIn(member(hour));
    const ids = routeTree
      .slice(
        routeTree.indexOf("\n  id:\n"),
        routeTree.indexOf("fileRoutesById:")
      )
      .matchAll(/'(?<id>\/[^']*)'/gu);
    const painted = [...ids].map(({ groups }) => {
      const id = groups?.id ?? "";
      const address = id
        .split("/")
        .filter((part) => part !== "_shell")
        .map((part) => {
          if (part === "$") {
            return "some/where";
          }
          return part.startsWith("$") ? "abc" : part.replace(/_$/u, "");
        })
        .join("/");
      return [id, firstPaint(address === "" ? "/" : address).shell];
    });
    expect(painted).toStrictEqual(
      painted.map(([id = ""]) => [
        id,
        (framed(id) && "frame") || (id === "/sign-in" && "sign-in") || "own",
      ])
    );
  });

  it("paints a decision on its own ground for whoever isn't signed in", () => {
    expect(firstPaint("/decisions/abc").shell).toBe("own");
  });
});
