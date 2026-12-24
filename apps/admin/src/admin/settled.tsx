/**
 * What a page shows of a read its loader didn't wait for: the shell of
 * the page renders at once, from what the admin recorded itself, and
 * the part that needs a core's answer suspends until it comes. Read
 * again (a loader run once its answer went stale, or on Try again), the
 * page keeps showing the answer it has until the new one comes, rather
 * than the read's placeholder: stale while it revalidates.
 */
import { use, useDeferredValue, useEffect, useState } from "react";

/** A value a loader has, or will have. */
export type Deferred<T> = T | PromiseLike<T>;

/**
 * A part of a page as its loader read it, each part on its own
 * (`Promise.allSettled`): what it read, or that reading it failed. One
 * that failed says so in its place (`UnreadPart`, src/admin/failure.tsx),
 * and the rest of the page shows.
 */
export type Part<T> = PromiseSettledResult<T>;

/** What `part` read; undefined when reading it failed. */
export const partValue = <T,>(part: Part<T>): T | undefined =>
  part.status === "fulfilled" ? part.value : undefined;

/** A value already in, as `use` takes it: settled, so it reads it at once. */
interface SettledThenable<T> extends PromiseLike<T> {
  status: "fulfilled";
  value: T;
}

/**
 * `value` as a thenable already settled, marked as React marks one it
 * has read (`status`, `value`), so `use` returns it without suspending.
 * Not a Promise: one made while rendering one request and kept for the
 * next would be another request's I/O to the Workers runtime.
 */
const settledThenable = <T,>(value: T): SettledThenable<T> => ({
  status: "fulfilled",
  value,
  // A promise only when one is asked for, in the request asking. It
  // never rejects (`value` is no thenable), so no rejection handler runs.
  // oxlint-disable-next-line unicorn/no-thenable -- a thenable is what `use` takes
  then: async (onFulfilled) => await Promise.resolve(value).then(onFulfilled),
});

/** Whether `value` is a thenable: a read still under way, as a loader hands it. */
const isThenable = <T,>(value: Deferred<T>): value is PromiseLike<T> =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "then") === "function";

/** Each value already in, as its settled thenable: the same one every render. */
const settledThenables = new WeakMap<object, SettledThenable<unknown>>();

/** `value` as a thenable: itself when it is a promise, else settled already. */
const thenableOf = <T,>(value: Deferred<T>): PromiseLike<T> => {
  if (isThenable(value)) {
    return value;
  }
  if (typeof value !== "object" || value === null) {
    return settledThenable(value);
  }
  const held = settledThenables.get(value);
  if (held !== undefined) {
    // SAFETY: held for `value` alone, as a thenable of it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    return held as PromiseLike<T>;
  }
  const made = settledThenable(value);
  settledThenables.set(value, made);
  return made;
};

/**
 * `value` once it settles: the component suspends until it first does,
 * and later, while a new one is read, shows the one it had. Rendered
 * keyed by what it is of (an organization), so another one's never
 * shows in its place. `use` is called on every render, for a value as
 * for a promise: React requires a component to call it the same way
 * each time.
 */
export const useSettled = <T,>(value: Deferred<T>): T =>
  use(useDeferredValue(thenableOf(value)));

/** Whether `value` is still a read, rather than its answer. */
const isUnderWay = <T,>(value: Deferred<T>): value is PromiseLike<T> =>
  typeof value === "object" &&
  value !== null &&
  typeof Reflect.get(value, "then") === "function";

/** Whether React marked `read` settled, as it does a thenable it read (`use`). */
const isMarkedIn = <T,>(
  read: PromiseLike<T>
): read is PromiseLike<T> & { status: "fulfilled"; value: T } =>
  Reflect.get(read, "status") === "fulfilled";

/** `value` when it is in already: its answer, or a read React marked settled; else null. */
const inAlready = <T,>(value: Deferred<T>): T | null => {
  if (!isUnderWay(value)) {
    return value;
  }
  return isMarkedIn(value) ? value.value : null;
};

/**
 * `value` as it stands now: null until it is in, never waiting for it, so
 * a part that shows at once says what it can and adds the rest as the
 * answer comes, without being swapped for anything. A newer read shows
 * once it is in; until then, the one before.
 */
export const useSettledNow = <T,>(value: Deferred<T>): T | null => {
  const [now, setNow] = useState(() => inAlready(value));
  useEffect(() => {
    let current = true;
    const answered = async () => {
      try {
        const answer = await value;
        if (current) {
          setNow(() => answer);
        }
      } catch {
        // A read that fails is told by the page itself, never here.
      }
    };
    void answered();
    return () => {
      current = false;
    };
  }, [value]);
  return now;
};

/** How often the words of an `Ago` are worked out again. */
const agoEveryMs = 30_000;

const relative = new Intl.RelativeTimeFormat("en", { numeric: "auto" });

/** How long ago `at` was at `now`, in words: just now, or minutes, hours or days ago. */
export const agoWords = (at: number, now: number): string => {
  const minutes = Math.floor((now - at) / 60_000);
  if (minutes < 1) {
    return "just now";
  }
  if (minutes < 60) {
    return relative.format(-minutes, "minute");
  }
  const hours = Math.floor(minutes / 60);
  return hours < 24
    ? relative.format(-hours, "hour")
    : relative.format(-Math.floor(hours / 24), "day");
};

/** How long ago `at` was, kept up to date while it shows. */
export const Ago = ({ at }: { at: string }) => {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => {
      setNow(Date.now());
    }, agoEveryMs);
    return () => {
      clearInterval(timer);
    };
  }, []);
  return <time dateTime={at}>{agoWords(Date.parse(at), now)}</time>;
};
