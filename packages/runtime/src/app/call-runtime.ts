import { AsyncLocalStorage } from "node:async_hooks";

import {
  serverLogLevels,
  serverLogMaxLines,
  serverLogMaxMessage,
} from "@grasp-os/shared/function-limits";
import { readJsonValue } from "@grasp-os/shared/functions";
import { valueDepth } from "@grasp-os/shared/value-depth";

import { fixedOf, installMutationRuntime } from "./mutation-runtime.ts";
import type { Fixed, MutationStart } from "./mutation-runtime.ts";

// What one call of an App's server functions has of its isolate that no
// other call has. Core keeps one isolate per App, kind (live, preview,
// a test run) and build, and runs every call of it there, by everyone in
// the organisation, one after another
// and at once (core's release-runner.ts). Everything else a call has is
// made for it and handed down: its context and channel (run-function.ts),
// and on core's side its budget, its transaction and who it is for
// (function-host.ts). Two things App code reads through globals, so no
// argument reaches them, and each call gets its own through the async
// context it runs in (`AsyncLocalStorage`, the isolate's `nodejs_als`):
//
// - A mutation's time and randomness (mutation-runtime.ts): a query or an
//   action running alongside it reads the platform's, and another
//   mutation its own.
// - What it writes with `console`: its first lines, held to size, handed
//   back with its answer, never another call's. What code writes outside
//   any call (as its modules load), or after its call answered, is kept by
//   none.
//
// A call's async context is what its code continues in: awaits, the
// channel's answers, timers and microtasks it starts. It keeps calls'
// clocks and lines apart for code that means no harm; it is not a
// security boundary. App code that sets out to run something in another
// call's context (an `AsyncLocalStorage` snapshot taken there, say)
// reaches that call's clock and console, never what it reads or who it is
// for, which the context doesn't hold. `getStore` and `run` are bound as
// the runtime installs, before any App module loads (core's
// release-runner.ts), so App code that replaces them on
// `AsyncLocalStorage.prototype` later changes nothing here.
//
// It also reads what App code answers, as the host reads a value
// (`jsonAnswer`), with `JSON.stringify` as it was when this module loaded,
// before any App module: a package that replaces it by accident doesn't
// change how the App's answers are read.
//
// And it puts V8's stack-trace settings (`Error.stackTraceLimit`,
// `Error.prepareStackTrace`) back as every module left them when each call
// ends: they stay assignable once the built-ins are frozen, for packages
// that read stack frames (the runtime's hardening.ts), so neither a hook
// one call installs nor a limit outside data set runs on in the calls
// that start after it. Calls that run at the same time share them.

/** `JSON.stringify`, as this module loads: before any App module. */
const { stringify } = JSON;

/** Reflect's, as this module loads: before any App module. */
const { get, set } = Reflect;

/**
 * The JSON text of `value`, what App code answered, read as the host reads
 * a value before it is serialized (JSON alone would turn NaN, or an
 * undefined in an array, into a valid null): undefined for anything JSON
 * can't carry as it is.
 */
export const jsonAnswer = (value: unknown): string | undefined => {
  const json = readJsonValue(value, 1, valueDepth);
  return json === undefined ? undefined : stringify(json);
};

/** A line one call wrote with `console`, as the isolate hands it back. */
interface CallLine {
  /** When, in milliseconds since the epoch, by the platform's clock. */
  readonly at: number;
  readonly level: (typeof serverLogLevels)[number];
  readonly message: string;
}

/** One call, as its async context holds it. */
interface Call {
  /** A mutation's time and randomness; none for a query or an action. */
  readonly fixed: Fixed | undefined;
  readonly lines: CallLine[];
  /** Whether it still runs: a line written after it answered is dropped. */
  open: boolean;
}

/** One part of a `console` call as text. */
const partOf = (part: unknown): string => {
  if (typeof part === "string") {
    return part;
  }
  // An error's own properties aren't enumerable: JSON would say "{}".
  if (part instanceof Error) {
    return part.stack ?? `${part.name}: ${part.message}`;
  }
  try {
    return JSON.stringify(part) ?? String(part);
  } catch {
    return String(part);
  }
};

/** How a call runs: its work in its own context, then what it wrote. */
export type RunCall = <Answer>(
  start: MutationStart | null,
  work: () => Promise<Answer>
) => Promise<{ answer: Answer; lines: CallLine[] }>;

/**
 * Puts each call's own clock, randomness and console in place, for the
 * isolate's life (see the header), and answers how a call runs: `work`,
 * in a context of its own, a mutation's from its `start` (its receipt's,
 * from core), then the lines it wrote.
 */
export const installCallRuntime = (): RunCall => {
  // The `Error` every module sees (the hardening's), and its stack-trace
  // settings as every module left them: read as the first call starts,
  // before any call's code runs.
  const errors = Error;
  let settled: { limit: unknown; prepare: unknown } | undefined;
  const calls = new AsyncLocalStorage<Call>();
  // Bound now, before any App module loads: see the header.
  const current = calls.getStore.bind(calls);
  const within = calls.run.bind(calls);
  // The platform's clock, before the mutation runtime replaces it: a line
  // keeps when it was written, in a mutation too.
  const platformNow = Date.now.bind(Date);
  installMutationRuntime(() => current()?.fixed);
  for (const level of serverLogLevels) {
    console[level] = (...parts: unknown[]): void => {
      const call = current();
      if (
        call === undefined ||
        !call.open ||
        call.lines.length >= serverLogMaxLines
      ) {
        return;
      }
      // Logging never throws into the App's code, as on Cloudflare: a
      // value that can't be printed (its toString throws) is a placeholder.
      let message: string;
      try {
        message = parts.map(partOf).join(" ").slice(0, serverLogMaxMessage);
      } catch {
        message = "[unprintable]";
      }
      // Printing a value may log too (its toJSON): those lines may have
      // filled the call's lines meanwhile.
      if (call.lines.length < serverLogMaxLines) {
        call.lines.push({ at: platformNow(), level, message });
      }
    };
  }
  return async (start, work) => {
    settled ??= {
      limit: get(errors, "stackTraceLimit"),
      prepare: get(errors, "prepareStackTrace"),
    };
    const { limit, prepare } = settled;
    const call: Call = {
      fixed: start === null ? undefined : fixedOf(start),
      lines: [],
      open: true,
    };
    try {
      const answer = await within(call, work);
      return { answer, lines: [...call.lines] };
    } finally {
      call.open = false;
      set(errors, "stackTraceLimit", limit);
      set(errors, "prepareStackTrace", prepare);
    }
  };
};
