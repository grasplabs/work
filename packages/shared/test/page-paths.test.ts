import { describe, expect, it } from "vite-plus/test";

import { pageAt } from "../src/page-paths.ts";

// Which page an address is at, decided one way by the web's boot and
// preload scripts and by core's headers.

describe("the page an address is at", () => {
  it("matches an address and its page whatever the case or trailing slash of either", () => {
    const paths = { interview: "/Interviews/", setup: "/setup" };
    expect(
      [
        "/interviews",
        "/INTERVIEWS//",
        "/interviews/no/such/page",
        "/interviewsx",
        "/Setup/",
        "/",
      ].map((pathname) => pageAt(pathname, paths))
    ).toStrictEqual([
      "interview",
      "interview",
      "interview",
      undefined,
      "setup",
      undefined,
    ]);
  });

  it("holds every address under the root", () => {
    expect(
      ["/", "/interviews", "/brain/interviews"].map((pathname) =>
        pageAt(pathname, { root: "/" })
      )
    ).toStrictEqual(["root", "root", "root"]);
  });
});
