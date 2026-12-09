import type { PageProblem } from "@grasp-os/shared/pages";
import { describe, expect, it } from "vite-plus/test";

import { reportProblems, reportTo } from "../src/app/page-problems.ts";

// What a frame's page reports to its App's error log as it runs
// (page-problems.ts), in a real browser: a module the browser couldn't
// load is no problem of the App's, and goes to the page instead, which
// starts the frame afresh (the web's page-host.ts).

/** A failed import: the browser's own error for a module it couldn't load, `address`. */
const importFailure = async (address: string): Promise<unknown> => {
  try {
    await import(address);
  } catch (error) {
    return error;
  }
  throw new Error(`${address} loaded`);
};

/** What the browser tells of a promise left rejected with `reason`. */
const unhandled = (reason: unknown): PromiseRejectionEvent =>
  new PromiseRejectionEvent("unhandledrejection", {
    promise: Promise.resolve(),
    reason,
  });

describe("a frame's page reporting what went wrong as it runs", () => {
  it("tells the page, never the App's error log, of a module the browser couldn't load as the page imported it, and reports what the App's own code threw", async () => {
    const reported: Pick<PageProblem, "kind" | "message">[] = [];
    reportTo(({ kind, message }) => {
      // Not the test runner's own `console.error` of what it heard,
      // which is reported as a library's warning (console-origin.ts).
      if (kind !== "warning") {
        reported.push({ kind, message });
      }
    });
    let unloaded = 0;
    const directory = new URL("/no-such-app/", location.href).href;
    reportProblems(`${directory}routes.js`, () => {
      unloaded += 1;
    });
    dispatchEvent(unhandled(await importFailure(`${directory}chart.js`)));
    dispatchEvent(unhandled(new TypeError("parts is not a function")));

    expect({ unloaded, reported }).toStrictEqual({
      unloaded: 1,
      reported: [{ kind: "rejection", message: "parts is not a function" }],
    });
  });
});
