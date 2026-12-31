import { pageLimits } from "@grasp-os/shared/page-limits";
import type { PageProblem } from "@grasp-os/shared/pages";
import { isOutOfReach, isPreviewLimit } from "@grasp-os/shared/preview-reach";
import { Component, createElement } from "react";
import type { ReactNode } from "react";

import { GraspError } from "../client/client-error.ts";
import { calledByApp } from "./console-origin.ts";
import { notLoaded } from "./preview-updates.ts";

// What goes wrong in the pages: reported to the App for its error log (a
// draft's preview's, for the next check of the draft), and shown in place
// of what failed to render.

/** What a report says of a problem: its message and stack, and its error's code. */
type Described = Pick<PageProblem, "message" | "stack" | "code">;

/**
 * An error's message and stack, and its code when it has one (a platform
 * refusal's message is in the viewer's language; its code is what the
 * log goes by), as far as it has them, never throwing.
 */
const read = (value: unknown): Described => {
  try {
    if (value instanceof Error) {
      // As a library may have set them: not always text.
      const message: unknown = value.message;
      const stack: unknown = value.stack;
      const code: unknown = Reflect.get(value, "code");
      return {
        message: String(message),
        stack: typeof stack === "string" ? stack : undefined,
        ...(typeof code === "string" ? { code } : {}),
      };
    }
    return { message: typeof value === "string" ? value : String(value) };
  } catch {
    return { message: "(an error that can't be shown)" };
  }
};

/**
 * An error's message and stack, cut to what a report keeps. A stack names
 * each module by its address, served on the App's own address
 * (`pageModulePath`: `/_app/<scope>/<hash>.js`).
 */
export const describe = (value: unknown): Described => {
  const { message, stack, code } = read(value);
  return {
    message: message.slice(0, pageLimits.report.message),
    stack: stack?.slice(0, pageLimits.report.stack),
    ...(code === undefined ? {} : { code }),
  };
};

/** Where the frame's problems go, once its runtime runs (`reportTo`). */
let reporter: ((problem: PageProblem) => void) | undefined;

/** Sends the frame's problems to `send` from now on (page-runtime.ts). */
export const reportTo = (send: (problem: PageProblem) => void): void => {
  reporter = send;
};

/** Reports `problem`, never failing the page, or reporting itself. */
export const report = (problem: PageProblem): void => {
  try {
    reporter?.(problem);
  } catch {
    // Reporting must never fail the page, or report itself.
  }
};

/**
 * Reports `value`, what went wrong, as a problem of `kind`, as
 * the runtime's own reports are: for a preview's runtime, whose updates
 * fail outside what the runtime sees (preview-runtime.ts).
 */
export const reportProblem = (
  kind: "error" | "rejection",
  value: unknown
): void => {
  report({ kind, ...describe(value) });
};

/**
 * Whether `value`, something a page threw or logged, is the refusal of a
 * call that asked for what a preview can't reach: no mistake in its code.
 */
export const beyondPreview = (value: unknown): boolean =>
  value instanceof Error && isOutOfReach(Reflect.get(value, "code"));

/**
 * Reports the pages' uncaught errors and `console.error` calls:
 * `entry` is the address of the route tree's module, beside which
 * every App module of the frame is (core's apps/pages/frame/document.ts). A
 * module of the frame the browser couldn't load (`notLoaded`) is no problem
 * of the App's code: its error log hears nothing of it. In a `preview`, what
 * its limit refused is only a warning (`beyondPreview`).
 */
export const reportProblems = (entry: string, preview = false): void => {
  const appDirectory = new URL("./", entry).href;
  const kindOf = (
    kind: PageProblem["kind"],
    ...values: readonly unknown[]
  ): PageProblem["kind"] =>
    preview && values.some(beyondPreview) ? "warning" : kind;
  addEventListener("error", (event) => {
    const value: unknown = event.error ?? event.message;
    if (!notLoaded(value, appDirectory)) {
      report({ kind: kindOf("error", value), ...describe(value) });
    }
  });
  addEventListener("unhandledrejection", (event) => {
    if (!notLoaded(event.reason, appDirectory)) {
      report({
        kind: kindOf("rejection", event.reason),
        ...describe(event.reason),
      });
    }
  });
  const logError = console.error.bind(console);
  console.error = (...args: unknown[]) => {
    logError(...args);
    const [first] = args;
    const described = describe(first);
    // The App's own call is a problem; React's development warnings in a
    // preview, or a library's, only a warning (console-origin.ts).
    const fromApp = calledByApp(
      new Error("console.error called").stack ?? "",
      import.meta.url,
      appDirectory
    );
    report({
      kind: fromApp ? kindOf("console", ...args) : "warning",
      ...described,
      message: args
        .map((arg) => describe(arg).message)
        .join(" ")
        .slice(0, pageLimits.report.message),
    });
  };
};

/**
 * What a page shows in place of what failed to render: the failure's
 * own message when it is a structured SDK error (worded for people, and
 * never with a cause or stack, though App code can make one with any
 * message: this box is the App's, not the platform's), a plain sentence
 * otherwise, and a way to try again, but for what a draft never does.
 */
export const fallbackOf = (error: unknown, tryAgain: () => void): ReactNode =>
  createElement(
    "div",
    { role: "alert", className: "flex flex-col items-start gap-3 p-6" },
    createElement(
      "p",
      { className: "text-sm" },
      error instanceof GraspError
        ? error.message
        : "This page ran into a problem. Try again, and if it keeps happening, tell the person who built the App."
    ),
    // A plain button, not @grasp-os/app-kit's Button: the UI kit depends on
    // the SDK, so the SDK can't depend on it back. Styled with theme
    // utilities only, nothing arbitrary.
    error instanceof GraspError && isPreviewLimit(error.code)
      ? null
      : createElement(
          "button",
          {
            type: "button",
            className:
              "rounded-md border px-3 py-1.5 text-sm outline-none transition-colors hover:bg-muted focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50",
            onClick: tryAgain,
          },
          "Try again"
        )
  );

/** Whether `error` says this preview frame's build is out of date and needs a fresh open. */
export const isPreviewOutdated = (error: unknown): boolean =>
  error instanceof GraspError && error.code === "app.preview_outdated";

interface BoundaryProps {
  /**
   * Recovers from `error` when the person clicks Try again: returns
   * `true` when it asked the page around the frame to open anew (keeping
   * the fallback until the new frame takes over), or `false` after
   * retrying failed queries in place before the page renders again.
   */
  retry: (error: unknown) => boolean;
  children?: ReactNode;
}

/** What failed to render, if anything did (whatever was thrown, even `undefined`). */
interface BoundaryState {
  failure: { error: unknown } | null;
}

/**
 * The platform's error boundary around the App, for what
 * fails outside a route's own (`defaultErrorComponent`): a query that
 * fails throws while rendering, and lands here instead of blanking the
 * frame. React offers no hook for this, so it is the runtime's one class
 * component; the React Compiler leaves classes as they are.
 */
export class PageBoundary extends Component<BoundaryProps, BoundaryState> {
  constructor(props: BoundaryProps) {
    super(props);
    this.state = { failure: null };
  }

  static getDerivedStateFromError(error: unknown): BoundaryState {
    return { failure: { error } };
  }

  override render(): ReactNode {
    const { failure } = this.state;
    if (failure === null) {
      return this.props.children;
    }
    return fallbackOf(failure.error, () => {
      if (this.props.retry(failure.error)) {
        return;
      }
      this.setState({ failure: null });
    });
  }
}
