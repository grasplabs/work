import { describe, expect, it } from "vite-plus/test";

import { appHref, isAppPath, pageHref } from "./app-address.ts";

const address = { root: "/apps/X", sub: "/apps/X/pages" };
const full = { root: "/apps/X/full", sub: "/apps/X/full" };

describe("an App's routes in the page's address", () => {
  it("gives the frame a bare `/` at the App's own address, whatever the workspace's search or hash there", () => {
    expect([
      appHref(address, "/apps/X"),
      appHref(address, "/apps/X?view=code"),
      appHref(address, "/apps/X?view=data&env=live#top"),
    ]).toStrictEqual(["/", "/", "/"]);
  });

  it("writes the App's `/` with a search or a hash under its pages, and reads it back as the App wrote it", () => {
    const written = ["/?tab=2", "/#sec", "/?tab=2#sec"].map((href) =>
      pageHref(address, href)
    );

    expect(written).toStrictEqual([
      "/apps/X/pages?tab=2",
      "/apps/X/pages#sec",
      "/apps/X/pages?tab=2#sec",
    ]);
    expect(written.map((href) => appHref(address, href))).toStrictEqual([
      "/?tab=2",
      "/#sec",
      "/?tab=2#sec",
    ]);
  });

  it("reads the App's `/` from its pages' address as the browser may write it, with a trailing slash", () => {
    expect(appHref(address, "/apps/X/pages/?tab=2")).toBe("/?tab=2");
  });

  it("writes a bare `/` as the App's own address", () => {
    expect(pageHref(address, "/")).toBe("/apps/X");
    expect(appHref(address, pageHref(address, "/"))).toBe("/");
  });

  it("writes every other route under the App's pages, with its search and hash, and reads it back", () => {
    const written = pageHref(address, "/notes/1?tab=2#body");

    expect(written).toBe("/apps/X/pages/notes/1?tab=2#body");
    expect(appHref(address, written)).toBe("/notes/1?tab=2#body");
  });

  it("keeps the App's search on a full page, whose own address is its pages'", () => {
    expect(pageHref(full, "/?tab=2")).toBe("/apps/X/full?tab=2");
    expect(appHref(full, "/apps/X/full?tab=2")).toBe("/?tab=2");
    expect(pageHref(full, "/")).toBe("/apps/X/full");
  });

  it("counts the App's own address and its pages as the App's, and nothing beside them", () => {
    expect(
      [
        "/apps/X",
        "/apps/X/pages",
        "/apps/X/pages/notes",
        "/apps/X/settings",
        "/apps/X/pagesmore",
      ].map((pathname) => isAppPath(address, pathname))
    ).toStrictEqual([true, true, true, false, false]);
  });
});
