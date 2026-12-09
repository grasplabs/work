import { pageLimits } from "@grasp-os/shared/page-limits";
import type { PageProblem } from "@grasp-os/shared/pages";
import { Component, createElement } from "react";
import type { ReactNode } from "react";

import { GraspError } from "./client-error.ts";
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
  if (value instanceof Error) {
    const code: unknown = Reflect.get(value, "code");
    return {
      message: value.message,
      stack: value.stack,
      ...(typeof code === "string" ? { code } : {}),
    };
  }
  try {
    return { message: typeof value === "string" ? value : String(value) };
  } catch {
    return { message: "(an error that can't be shown)" };
  }
};

/**
 * An error's message and stack, cut to what a report keeps: a stack names
 * each module by its whole address, which in this frame is the module's
 * code, so it is far longer than what is kept.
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
 * Reports the pages' uncaught errors and `console.error` calls:
 * `entry` is the address of the route tree's module, beside which
 * every App module of the frame is (core's page-frame.ts). A module of
 * the frame the browser couldn't load (`notLoaded`), as one the pages
 * import as they go, is no problem of the App's: it goes to `unloaded`
 * instead.
 */
export const reportProblems = (entry: string, unloaded: () => void): void => {
  const appDirectory = new URL("./", entry).href;
  const problem = (kind: "error" | "rejection", value: unknown): void => {
    if (notLoaded(value, appDirectory)) {
      unloaded();
    } else {
      report({ kind, ...describe(value) });
    }
  };
  addEventListener("error", (event) => {
    problem("error", event.error ?? event.message);
  });
  addEventListener("unhandledrejection", (event) => {
    problem("rejection", event.reason);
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
      kind: fromApp ? "console" : "warning",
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
 * otherwise, and a way to try again.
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
    createElement(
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

interface BoundaryProps {
  /** Reads the queries that failed again, before the page renders again. */
  retry: () => void;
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
      this.props.retry();
      this.setState({ failure: null });
    });
  }
}
