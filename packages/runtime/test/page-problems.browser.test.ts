import type { PageProblem } from "@grasp-os/shared/pages";
import { createElement } from "react";
import { createRoot } from "react-dom/client";
import { describe, expect, it, vi } from "vite-plus/test";

import { GraspError } from "../src/app/client/client-error.ts";
import {
  describe as describeProblem,
  fallbackOf,
  isPreviewOutdated,
  PageBoundary,
  reportProblems,
  reportTo,
} from "../src/app/page/page-problems.ts";

// What a frame's page reports to its App's error log as it runs
// (page-problems.ts), in a real browser: a module the browser couldn't
// load is no problem of the App's code, so the log hears nothing of it.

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

/** Renders `PageBoundary` around a child that throws `error`, then clicks Try again. */
const renderBoundary = async (error: GraspError, reopenOnOutdated: boolean) => {
  let renders = 0;
  let shouldThrow = true;
  const retries: string[] = [];
  let reopened = 0;
  const Child = () => {
    renders += 1;
    if (shouldThrow) {
      throw error;
    }
    return createElement("p", null, "Recovered");
  };
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  root.render(
    createElement(
      PageBoundary,
      {
        retry: (caught) => {
          retries.push(caught instanceof GraspError ? caught.code : "");
          if (reopenOnOutdated && isPreviewOutdated(caught)) {
            reopened += 1;
            return true;
          }
          shouldThrow = false;
          return false;
        },
      },
      createElement(Child)
    )
  );
  await vi.waitFor(() => {
    expect(container.querySelector("button")?.textContent).toBe("Try again");
  });
  const rendersBeforeClick = renders;
  container.querySelector("button")?.click();
  await vi.waitFor(() => {
    expect(retries).toHaveLength(1);
  });
  const textAfterClick = container.textContent ?? "";
  const rendersAfterClick = renders;
  root.unmount();
  container.remove();
  return {
    retries,
    reopened,
    remounted: rendersAfterClick > rendersBeforeClick,
    textAfterClick,
  };
};

describe("a frame's page reporting what went wrong as it runs", () => {
  it("never reports a module the browser couldn't load as the page imported it to the App's error log, and reports what the App's own code threw", async () => {
    const reported: Pick<PageProblem, "kind" | "message">[] = [];
    reportTo(({ kind, message }) => {
      // Not the test runner's own `console.error` of what it heard,
      // which is reported as a library's warning (console-origin.ts).
      if (kind !== "warning") {
        reported.push({ kind, message });
      }
    });
    const directory = new URL("/no-such-app/", location.href).href;
    reportProblems(`${directory}routes.js`);
    dispatchEvent(unhandled(await importFailure(`${directory}chart.js`)));
    dispatchEvent(unhandled(new TypeError("parts is not a function")));

    expect(reported).toStrictEqual([
      { kind: "rejection", message: "parts is not a function" },
    ]);
  });

  it("reports an error whose message or stack a library set to something other than text", () => {
    const odd = Object.assign(new Error("Placeholder"), {
      message: { reason: "quota" },
      stack: 7,
    });
    const unreadable = Object.assign(new Error("Placeholder"), {
      message: {
        toString: () => {
          throw new Error("Not text.");
        },
      },
    });

    expect(describeProblem(odd)).toStrictEqual({
      message: "[object Object]",
      stack: undefined,
    });
    expect(describeProblem(unreadable)).toStrictEqual({
      message: "(an error that can't be shown)",
      stack: undefined,
    });
  });

  it("says only as a warning what a preview can't reach, however the App's code lets it through", () => {
    const refusal = new GraspError({
      code: "app.preview_no_sample",
      message: "Not in a preview.",
      category: "operational",
      retryable: false,
      requestId: null,
    });
    const kinds = (preview: boolean): string[] => {
      const reported: string[] = [];
      reportTo(({ kind, message }) => {
        if (message.includes("Not in a preview.")) {
          reported.push(kind);
        }
      });
      const { error: logged } = console;
      reportProblems(new URL("/app/routes.js", location.href).href, preview);
      dispatchEvent(unhandled(refusal));
      console.error = logged;
      return reported;
    };

    // The listeners of each `reportProblems` hear it: a published App's
    // page first, then a preview's beside it.
    const published = kinds(false);
    const beside = kinds(true);

    expect({
      published: published.at(-1),
      beside: beside.at(-1),
    }).toStrictEqual({
      published: "rejection",
      beside: "warning",
    });
  });

  it("offers to try again in place of what failed, but never what a draft can't do, which says so alone", async () => {
    const shown: Record<string, string> = {};
    for (const code of [
      "app.preview_side_effect",
      "app.preview_no_sample",
      "permission.unavailable",
    ]) {
      const container = document.createElement("div");
      const root = createRoot(container);
      root.render(
        fallbackOf(
          new GraspError({
            code,
            message: "Not now.",
            category: "operational",
            retryable: false,
            requestId: null,
          }),
          () => {
            throw new Error("Nobody pressed it");
          }
        )
      );
      // oxlint-disable-next-line no-await-in-loop -- one after the other
      await vi.waitFor(() => {
        expect(container.querySelector('[role="alert"]')).not.toBeNull();
      });
      shown[code] = container.textContent ?? "";
      root.unmount();
    }

    expect(shown).toStrictEqual({
      "app.preview_side_effect": "Not now.",
      "app.preview_no_sample": "Not now.",
      "permission.unavailable": "Not now.Try again",
    });
  });

  it("asks to reopen rather than reset in place when Try again handles app.preview_outdated, and resets in place for other errors", async () => {
    const outdated = new GraspError({
      code: "app.preview_outdated",
      message: "The App changed since this preview opened. Reload the page.",
      category: "operational",
      retryable: false,
      requestId: null,
    });
    const transient = new GraspError({
      code: "function.unreachable",
      message: "Try again.",
      category: "operational",
      retryable: true,
      requestId: null,
    });

    const outdatedResult = await renderBoundary(outdated, true);
    const transientResult = await renderBoundary(transient, true);
    const readOnlyResult = await renderBoundary(outdated, false);

    expect({
      outdatedResult,
      transientResult,
      readOnlyResult,
    }).toStrictEqual({
      outdatedResult: {
        retries: ["app.preview_outdated"],
        reopened: 1,
        remounted: false,
        textAfterClick:
          "The App changed since this preview opened. Reload the page.Try again",
      },
      transientResult: {
        retries: ["function.unreachable"],
        reopened: 0,
        remounted: true,
        textAfterClick: "Recovered",
      },
      readOnlyResult: {
        retries: ["app.preview_outdated"],
        reopened: 0,
        remounted: true,
        textAfterClick: "Recovered",
      },
    });
  });
});
