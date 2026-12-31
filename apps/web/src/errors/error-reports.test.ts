import { describe, expect, it } from "vite-plus/test";

import { CoreDroppedError } from "../core/core-dropped-error.ts";
import { CoreTimeoutError, timeoutMs } from "../core/core.ts";
import { isFileGone, isPageFault } from "./error-reports.ts";

// A page's script file that a new release took away, as each browser says
// it, loads Grasp anew (route-error.tsx); anything else is not that.

const gone = [
  // Chromium
  new TypeError(
    "Failed to fetch dynamically imported module: https://grasp.example/assets/page-1a2b.js"
  ),
  // Firefox
  new TypeError(
    "error loading dynamically imported module: https://grasp.example/assets/page-1a2b.js"
  ),
  // Safari
  new TypeError("Importing a module script failed."),
];

describe("a page's file gone after a release", () => {
  it("is told apart in every browser, and isn't a fault to report", () => {
    expect(
      gone.map((error) => [isFileGone(error), isPageFault(error)])
    ).toStrictEqual([
      [true, false],
      [true, false],
      [true, false],
    ]);
  });

  it("is no other error", () => {
    const other = new TypeError("Cannot read properties of undefined");
    expect([isFileGone(other), isPageFault(other)]).toStrictEqual([
      false,
      true,
    ]);
  });
});

describe("what isn't the page's fault to report", () => {
  it("leaves out core out of reach and a connection that dropped under a call, and keeps the page's own", () => {
    expect([
      isPageFault(new CoreTimeoutError(timeoutMs)),
      isPageFault(
        new CoreDroppedError(new Error("Peer closed WebSocket: 1006"))
      ),
      isPageFault(new TypeError("Cannot read properties of undefined")),
    ]).toStrictEqual([false, false, true]);
  });
});
