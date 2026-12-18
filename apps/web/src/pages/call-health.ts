import type { FrameCall } from "@grasp-os/runtime/page";
import { isExpectedCode } from "@grasp-os/shared/errors";
import { categoryOf } from "@grasp-os/shared/functions";

// Whether an App's calls of its server code work, as its frame tells each
// one went (page-bridge.ts `called`): what the page says over an App that
// runs but has nothing to show (page-frame.tsx). An App that catches a
// failed call draws what it likes, a whole page of "couldn't load" too, so
// the page goes by the calls themselves. The frame runs the App's code, so
// what it tells is the App's word: it decides only which of Grasp's own
// sentences shows, and nothing of it is drawn or sent but a function's name
// held to a name's shape, and a code of the platform's own.

/**
 * Why a call failed, as the page can help with it:
 * - `sandbox`: it asked for what a preview never reaches;
 * - `unavailable`: for a connection, the Brain or a model the App isn't
 *   given;
 * - `error`: the App's own code, or the platform, failed.
 */
export type CallCause = "sandbox" | "unavailable" | "error";

/** What fails of a running App's calls now. */
export interface CallTrouble {
  readonly cause: CallCause;
  /** The platform's code it failed with. */
  readonly code: string;
  /** The function that failed, where the frame named one. */
  readonly name: string | null;
  /**
   * Whether nothing of the App works: what failed was read as the App
   * opened, and no call has succeeded since its frame started.
   */
  readonly blocking: boolean;
}

/** The refusals the page has words of its own for. */
const refusals: Readonly<Record<string, CallCause>> = {
  "app.preview_side_effect": "sandbox",
  "permission.unavailable": "unavailable",
};

/** The failures of a run of its code that say nothing of whose they were, or that it took too long. */
const failedRuns: ReadonlySet<string> = new Set([
  "internal.unexpected",
  "app.failed",
  "app.answer_invalid",
  "function.deadline_exceeded",
  "function.sandbox_lost",
]);

/**
 * Why a call that failed with `code` did; undefined for what isn't the
 * App's to fix: an error the App means, a refusal of the person, something
 * that passes by itself, and any code not known here.
 */
const causeOf = (code: string): CallCause | undefined => {
  const refused = Object.hasOwn(refusals, code) ? refusals[code] : undefined;
  if (refused !== undefined) {
    return refused;
  }
  if (failedRuns.has(code)) {
    return "error";
  }
  const category = isExpectedCode(code) ? categoryOf(code) : undefined;
  return category === "source" || category === "contract" ? "error" : undefined;
};

/** A function's path as App code may name one: `notes.create`. */
const functionName = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/u;

/** The longest name kept of a function. */
const nameMost = 128;

/** Most functions whose failures are kept at once. */
const failingMost = 50;

/** Which trouble the page says first: what Grasp can fix in the App's code. */
const order: readonly CallCause[] = ["error", "unavailable", "sandbox"];

/** Follows the calls of one start of an App's frame, and tells what fails of them. */
export class CallHealth {
  readonly #tell: (trouble: CallTrouble | null) => void;
  #succeeded = false;
  /** What fails now, by function: until it succeeds. */
  readonly #failing = new Map<
    string,
    Omit<CallTrouble, "blocking"> & { readonly opens: boolean }
  >();
  #told: CallTrouble | null = null;

  constructor(tell: (trouble: CallTrouble | null) => void) {
    this.#tell = tell;
  }

  /** A call, live query or stream went as `call` says. */
  called({ name: named, kind, outcome, code, waiting }: FrameCall): void {
    const name =
      named !== null && named.length <= nameMost && functionName.test(named)
        ? named
        : null;
    const key = name ?? "";
    if (outcome === "succeeded") {
      this.#succeeded = true;
      this.#failing.delete(key);
    } else if (outcome === "failed" && code !== null) {
      const cause = causeOf(code);
      if (cause === undefined) {
        // It ran, and said no: what it failed with before is over.
        this.#failing.delete(key);
      } else if (this.#failing.has(key) || this.#failing.size < failingMost) {
        // A mutation is the person's own act on an App that shows already.
        this.#failing.set(key, {
          cause,
          code,
          name,
          opens: kind !== "mutation",
        });
      }
    }
    this.#say(waiting);
  }

  /** The frame runs other code now: what failed was the code before's. */
  renewed(): void {
    this.#failing.clear();
    this.#say(0);
  }

  /**
   * Tells what fails now, if that changed. Held while nothing has
   * succeeded and some calls still wait (`waiting`): one of them may yet
   * show the App.
   */
  #say(waiting: number): void {
    const failing = [...this.#failing.values()];
    const [first] = order.flatMap((cause) =>
      failing.filter((each) => each.cause === cause)
    );
    if (first !== undefined && !this.#succeeded && waiting > 0) {
      return;
    }
    const next: CallTrouble | null =
      first === undefined
        ? null
        : {
            cause: first.cause,
            code: first.code,
            name: first.name,
            blocking: !this.#succeeded && failing.some(({ opens }) => opens),
          };
    const told = this.#told;
    if (
      next?.cause === told?.cause &&
      next?.code === told?.code &&
      next?.name === told?.name &&
      next?.blocking === told?.blocking
    ) {
      return;
    }
    this.#told = next;
    this.#tell(next);
  }
}
