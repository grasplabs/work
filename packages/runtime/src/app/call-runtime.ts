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
// other call has. Core keeps one isolate per App build and runs every
// call of it there, by everyone in the organisation, one after another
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

/** `JSON.stringify`, as this module loads: before any App module. */
const { stringify } = JSON;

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

const { defineProperty, getOwnPropertyDescriptor, getOwnPropertyNames } =
  Object;

/**
 * The prototypes a careless deep merge of parsed text writes to: through
 * `__proto__` or `constructor.prototype` of a plain object, or of an array
 * at the merged path.
 */
const mergedInto = [Object.prototype, Array.prototype];

/**
 * Takes the prototypes' own properties as they are now, once the App's
 * modules have loaded (what a package adds as it loads stays), and answers
 * what puts back, after each call, every string-keyed property holding a
 * value that isn't a function: removed if the call added it, as it was if
 * the call changed it. That is all parsed text can write there, so a value
 * a person's text planted through a careless merge lasts until its call
 * ends, never to the next caller's; a call running alongside may see it
 * meanwhile. Functions, accessors and symbols stay as a call left them, as
 * a package may patch a method on first use.
 */
export const keepPrototypes = (): (() => void) => {
  const kept = mergedInto.map((prototype) => ({
    prototype,
    before: new Map(
      getOwnPropertyNames(prototype).map((key) => [
        key,
        getOwnPropertyDescriptor(prototype, key),
      ])
    ),
  }));
  return () => {
    for (const { prototype, before } of kept) {
      for (const key of getOwnPropertyNames(prototype)) {
        const now = getOwnPropertyDescriptor(prototype, key);
        const was = before.get(key);
        if (
          now !== undefined &&
          "value" in now &&
          typeof now.value !== "function"
        ) {
          if (was === undefined) {
            Reflect.deleteProperty(prototype, key);
          } else if (!Object.is(now.value, was.value)) {
            defineProperty(prototype, key, was);
          }
        }
      }
    }
  };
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
    }
  };
};
