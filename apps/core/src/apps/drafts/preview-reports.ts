import { isDraftFault } from "@grasp-os/shared/functions";
import type { FunctionResult } from "@grasp-os/shared/functions";
import type { ServerLog } from "@grasp-os/shared/pages";
import { isOutOfReach } from "@grasp-os/shared/preview-reach";
import type { PreviewProblem } from "@grasp-os/shared/previews";

// What an App's preview of its draft ran into (preview.ts), for the
// next check of the draft by any builder's agent (chat/assistant/builds.ts): a
// plain list, read as it is when the check runs, and failing it while it
// has anything. The App's preview, open by any of its builders, adds what
// its page reported (uncaught errors,
// unhandled rejections, `console.error` calls); core adds what the draft's
// server code failed with on the page's calls. The agent's own calls
// (`tools.buildCall`) answer it directly and add nothing here. Next to the
// problems, what the draft's server code wrote with `console`, on anyone's
// calls (apps/functions/release-runner.ts): for the agent to read, failing
// nothing.
//
// Only the draft's current revision's problems are kept, in memory: a
// write starts the list afresh, and a restart loses it. With them, whether
// the preview reported on that revision at all (a problem, or a server
// call of its page; never the agent's calls or logs): a check right
// after a write waits a moment for the preview to catch up
// (check.ts), and says when it didn't. It waits only while
// someone has the preview open (loaded, called or reported on lately):
// any builder's open preview takes the draft's writes at once
// (preview.ts); the agent's own calls don't count.
//
// A problem is text the draft's code wrote, or what the person typed into
// the preview. It reaches the agent only as data in a check's result,
// never as instructions (chat/assistant/builds.ts). A preview reads no real
// data (runs.ts: a store of test data, no resources), so it carries
// none.

/** Most problems kept of one revision, warnings aside: the first ones. */
const maxProblems = 10;

/**
 * Most warnings kept of one revision (React's development warnings, say):
 * the first ones, in slots of their own, so warnings never take the place
 * of a problem that fails a check.
 */
const maxWarnings = 10;

/** Most lines of server `console` output kept of one revision: the newest. */
const maxLogs = 50;

/**
 * How long a preview counts as open after it was last loaded, called or
 * reported on: a check waits for it only while open.
 */
const openForMs = 10 * 60 * 1000;

/** Most characters of a server failure's message kept. */
const maxMessage = 2000;

/** The function a call's request names, as text for a problem's `at`. */
const functionOf = (request: unknown): string => {
  try {
    const parsed: unknown =
      typeof request === "string" ? JSON.parse(request) : undefined;
    const reference: unknown =
      typeof parsed === "object" && parsed !== null
        ? Reflect.get(parsed, "reference")
        : undefined;
    const name: unknown =
      typeof reference === "object" && reference !== null
        ? Reflect.get(reference, "name")
        : undefined;
    return typeof name === "string" ? name.slice(0, 256) : "function";
  } catch {
    return "function";
  }
};

/**
 * What a preview's call of a function of a draft of spec 8's layout
 * (runs.ts) failed with, as a problem of the draft: one of its
 * code (`source`) or of a contract a function or its caller broke
 * (`contract`), or code that doesn't seal, all the draft's to fix; as a
 * `warning` where it asked for what a preview can't reach
 * (`isOutOfReach`); nothing for a result that succeeded, an error the App
 * meant (`domain`), or a refusal that isn't the draft's (an out-of-date
 * preview, a person who lost access).
 */
export const functionProblem = (
  request: unknown,
  result: FunctionResult,
  /** What the draft's code threw, when the call hid it (`draftFailure`). */
  thrown?: string
): PreviewProblem | undefined => {
  if (result.ok) {
    return undefined;
  }
  // The draft's own code threw: what it said, as data, for its check.
  if (result.error.code === "internal.unexpected" && thrown !== undefined) {
    return {
      source: "server",
      at: functionOf(request),
      kind: "failed",
      message: thrown.slice(0, maxMessage),
    };
  }
  const outOfReach = isOutOfReach(result.error.code);
  if (!(outOfReach || isDraftFault(result.error.code))) {
    return undefined;
  }
  return {
    source: "server",
    at: functionOf(request),
    kind: outOfReach ? "warning" : "failed",
    message: `${result.error.code}: ${result.error.message}`.slice(
      0,
      maxMessage
    ),
  };
};

/**
 * What a preview of one revision ran into, what its server logged, and
 * whether the preview reported on it at all (`seen`).
 */
export interface Reports {
  problems: PreviewProblem[];
  logs: ServerLog[];
  seen: boolean;
}

/** The reports of one App's preview (preview.ts). */
export class PreviewReports {
  #reports: (Reports & { revision: number }) | undefined;

  /** When a viewer was last on the preview (`markOpen`). */
  #openedAt: number | undefined;

  /**
   * The checks waiting for the preview to report (`waitForReports`), each woken
   * as it does, and as its reports are dropped: each one reads again what
   * it waits for, and takes itself out once done.
   */
  readonly #waiting = new Set<() => void>();

  /** Wakes every check waiting (`waitForReports`). */
  #wake(): void {
    for (const wake of this.#waiting) {
      wake();
    }
  }

  /**
   * The reports of the preview of the draft at `revision`, to add to:
   * undefined for an earlier revision than the one kept, whose reports
   * are dropped; a later one starts afresh.
   */
  #reportsAt(revision: number): Reports | undefined {
    const kept = this.#reports;
    if (kept !== undefined && kept.revision > revision) {
      return undefined;
    }
    if (kept?.revision === revision) {
      return kept;
    }
    const fresh = { revision, problems: [], logs: [], seen: false };
    this.#reports = fresh;
    // A check of the revision before waits no more: nothing will report on it.
    this.#wake();
    return fresh;
  }

  /** Notes that a viewer's page reported on the draft at `revision`. */
  markSeen(revision: number): void {
    this.markOpen();
    const reports = this.#reportsAt(revision);
    if (reports !== undefined) {
      reports.seen = true;
      this.#wake();
    }
  }

  /**
   * Keeps `problem`, one the preview of the draft at `revision` ran
   * into, while there's room: the first ones, warnings in their own
   * slots (`maxWarnings`), so no number of them pushes out a problem. A
   * warning kept already isn't kept again: a page asks for the same thing
   * each time it renders.
   */
  report(revision: number, problem: PreviewProblem): void {
    this.markOpen();
    const reports = this.#reportsAt(revision);
    if (reports === undefined) {
      return;
    }
    reports.seen = true;
    const warning = problem.kind === "warning";
    const kept = reports.problems.filter(
      ({ kind }) => (kind === "warning") === warning
    );
    const known =
      warning &&
      kept.some(
        ({ source, at, message }) =>
          source === problem.source &&
          at === problem.at &&
          message === problem.message
      );
    if (!known && kept.length < (warning ? maxWarnings : maxProblems)) {
      reports.problems.push(problem);
    }
    this.#wake();
  }

  /**
   * Keeps `logs`, what the draft's server code at `revision` wrote with
   * `console` in its preview (apps/functions/release-runner.ts): the newest
   * ones.
   */
  log(revision: number, logs: ServerLog[]): void {
    const reports = this.#reportsAt(revision);
    if (reports !== undefined) {
      reports.logs = [...reports.logs, ...logs].slice(-maxLogs);
    }
  }

  /** What the preview of the draft at `revision` reported. */
  read(revision: number): Reports {
    const reports = this.#reports;
    return reports?.revision === revision
      ? { problems: reports.problems, logs: reports.logs, seen: reports.seen }
      : { problems: [], logs: [], seen: false };
  }

  /**
   * What the preview of the draft at `revision` reported, once it
   * reported on it at all (`seen`), or as it is after `waitMs`, or while
   * nobody has the preview open (`markOpen`): at once, or as soon as it
   * stops being open while it waits, or a newer revision's reports
   * started, as nothing reports on this one any more. Woken by each
   * report, never polled; its timer ends with its wait.
   */
  async waitForReports(revision: number, waitMs: number): Promise<Reports> {
    const until = Date.now() + waitMs;
    for (;;) {
      const now = this.read(revision);
      const left = Math.min(until, this.#openUntil()) - Date.now();
      if (now.seen || left <= 0 || (this.#reports?.revision ?? 0) > revision) {
        return now;
      }
      const woken = Promise.withResolvers<null>();
      const wake = (): void => {
        woken.resolve(null);
      };
      const timer = new AbortController();
      this.#waiting.add(wake);
      try {
        // oxlint-disable-next-line no-await-in-loop -- until it reported, or the wait ends
        await Promise.race([
          woken.promise,
          scheduler.wait(left, { signal: timer.signal }),
        ]);
      } finally {
        this.#waiting.delete(wake);
        timer.abort();
      }
    }
  }

  /** Notes that a viewer has the preview open: it loaded, called or reported. */
  markOpen(): void {
    this.#openedAt = Date.now();
  }

  /** Until when the preview counts as open (`openForMs`): never opened, never. */
  #openUntil(): number {
    return this.#openedAt === undefined
      ? Number.NEGATIVE_INFINITY
      : this.#openedAt + openForMs;
  }

  /** Forgets what the preview ran into, and that it was open. */
  drop(): void {
    this.#reports = undefined;
    this.#openedAt = undefined;
    this.#wake();
  }
}
