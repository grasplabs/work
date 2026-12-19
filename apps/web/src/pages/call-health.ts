import type { FrameCall } from "@grasp-os/runtime/page";
import { versionErrors } from "@grasp-os/shared/app-releases";
import type { PreviewAt } from "@grasp-os/shared/chat";
import { isExpectedCode } from "@grasp-os/shared/errors";
import { isDraftFault } from "@grasp-os/shared/functions";
import { dataErrors } from "@grasp-os/shared/stores";
import { submissionErrors } from "@grasp-os/shared/submissions";

// Whether an App's calls of its server code work, as its frame tells each
// one went (page-bridge.ts `called`): what the page says over an App that
// runs but has nothing to show (page-frame.tsx). An App that catches a
// failed call draws what it likes, a whole page of "couldn't load" too, so
// the page goes by the calls themselves. The frame runs the App's code, so
// what it tells is the App's word: it decides only which of Grasp's own
// sentences shows, and nothing of it is drawn or sent but a code of the
// platform's own. A function's name only tells one failure from another.

/**
 * Why a call failed, as the page can help with it:
 * - `sandbox`: it asked a preview for what it has no sample data for;
 * - `change`: it asked a preview to send or change something outside it;
 * - `unavailable`: for a connection, the Brain or a model the App isn't
 *   given;
 * - `error`: the App's own code, or the platform, failed.
 */
export type CallCause = "sandbox" | "change" | "unavailable" | "error";

/** What fails of a running App's calls now. */
export interface CallTrouble {
  readonly cause: CallCause;
  /** The platform's code it failed with. */
  readonly code: string;
  /**
   * The function that failed, where the frame named one: the App's word,
   * to know the failure by, never to draw or to tell an agent.
   */
  readonly name: string | null;
  /**
   * Whether nothing of the App works: a query it reads failed, and no
   * call has succeeded since its frame started.
   */
  readonly blocking: boolean;
  /**
   * Which of the person's acts a preview refused to send or change
   * something for, counted from 1 as each is refused, came last, while
   * what it called still fails so; 0 for none. The page says each one,
   * whatever else fails: nobody may take an answer for sent.
   */
  readonly refused: number;
}

/** The refusals the page has words of its own for. */
const refusals: Readonly<Record<string, CallCause>> = {
  "app.preview_no_sample": "sandbox",
  "app.preview_side_effect": "change",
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
 * Whether `code` is one the platform defines, never a word of the App's.
 * The families named are those nothing else here is sure to load.
 */
const isPlatformCode = (code: string): boolean =>
  isExpectedCode(code) ||
  [dataErrors, submissionErrors, versionErrors].some(
    ({ codeOf }) => codeOf({ code }) !== undefined
  );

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
  return isPlatformCode(code) && isDraftFault(code) ? "error" : undefined;
};

/** A function's path as App code may name one: `notes.create`. */
const functionName = /^[A-Za-z_$][\w$]*(?:\.[A-Za-z_$][\w$]*)*$/u;

/** The longest name kept of a function. */
const nameMost = 128;

/** Most functions whose failures are kept at once. */
const failingMost = 50;

/** Which trouble the page says first: what Grasp can fix in the App's code. */
const order: readonly CallCause[] = [
  "error",
  "unavailable",
  "sandbox",
  "change",
];

/** A preview's build as failures are kept by it; none for a live App's. */
const buildKey = (at: PreviewAt | undefined): string | undefined =>
  at === undefined ? undefined : JSON.stringify(at);

/** Whether the page would say `next` as it says `told`. */
const isSame = (next: CallTrouble | null, told: CallTrouble | null): boolean =>
  next?.cause === told?.cause &&
  next?.code === told?.code &&
  next?.name === told?.name &&
  next?.blocking === told?.blocking &&
  next?.refused === told?.refused;

/** Follows the calls of one start of an App's frame, and tells what fails of them. */
export class CallHealth {
  readonly #tell: (trouble: CallTrouble | null) => void;
  #succeeded = false;
  /** What fails now, by function: until it succeeds. */
  readonly #failing = new Map<
    string,
    Omit<CallTrouble, "blocking" | "refused"> & {
      /** Whether it is a query, which an App reads to show anything. */
      readonly reads: boolean;
      /** The build that called it (`buildKey`). */
      readonly build: string | undefined;
    }
  >();
  #told: CallTrouble | null = null;
  /** How many of the person's acts a preview refused so far. */
  #refused = 0;

  constructor(tell: (trouble: CallTrouble | null) => void) {
    this.#tell = tell;
  }

  /** A call, live query or stream went as `call` says, of a preview's build `at`. */
  called(
    { name: named, kind, outcome, code, waiting }: FrameCall,
    at?: PreviewAt
  ): void {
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
        if (cause === "change" && kind !== "query") {
          this.#refused += 1;
        }
        // A mutation or an action is an act on an App that shows already.
        this.#failing.set(key, {
          cause,
          code,
          name,
          reads: kind === "query",
          build: buildKey(at),
        });
      }
    }
    this.#say(waiting);
  }

  /**
   * The frame shows build `at` now: what failed of the code before's is
   * over, and what `at` itself failed at, as the frame tried it, stays.
   */
  renewed(at: PreviewAt): void {
    const build = buildKey(at);
    for (const [key, each] of this.#failing) {
      if (each.build !== build) {
        this.#failing.delete(key);
      }
    }
    this.#say(0);
  }

  /**
   * Tells what fails now, if that changed. Held while nothing has
   * succeeded and some calls still wait (`waiting`): one of them may yet
   * show the App. While nothing of the App works, it is a query's failure
   * that says why, never an action's or a mutation's, however it failed:
   * that is what the page covers the App with.
   */
  #say(waiting: number): void {
    const all = [...this.#failing.values()];
    const queries = all.filter(({ reads }) => reads);
    const blocking = !this.#succeeded && queries.length > 0;
    const failing = blocking ? queries : all;
    const [first] = order.flatMap((cause) =>
      failing.filter((each) => each.cause === cause)
    );
    if (first !== undefined && !this.#succeeded && waiting > 0) {
      return;
    }
    const refusing = all.some(
      ({ cause, reads }) => cause === "change" && !reads
    );
    const next: CallTrouble | null =
      first === undefined
        ? null
        : {
            cause: first.cause,
            code: first.code,
            name: first.name,
            blocking,
            refused: refusing ? this.#refused : 0,
          };
    if (isSame(next, this.#told)) {
      return;
    }
    this.#told = next;
    this.#tell(next);
  }
}
