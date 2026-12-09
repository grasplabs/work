// Held: an open state that a caller may keep (`open` with `onOpenChange`) or leave to the part
// that holds it, one way for every part that holds one: a sidebar's two, an app shell's panel's two.
//
//   const [open, setOpen, openNow] = useHeld(given, true, onOpenChange);
//
// `setOpen` takes a value or, as React's setState, an updater; `openNow()` is the value the next
// set builds on.
"use client";

import { useRef, useState } from "react";

/** An open state, or an updater of it. */
type OpenUpdate = boolean | ((open: boolean) => boolean);

/** A value or an updater of it, applied. */
const applied = (value: OpenUpdate, now: boolean) =>
  typeof value === "function" ? value(now) : value;

/**
 * A state the caller may keep (`given`, with its `onChange`) or leave to the part that holds it,
 * else `fallback`; kept by the caller, the caller's is the only copy. An updater builds on the call
 * before it in the same task (two in one event apply twice, as React's setState): what was set is
 * held until the task ends, whether or not the caller took it.
 */
export const useHeld = (
  given: boolean | undefined,
  fallback: boolean,
  onChange: ((now: boolean) => void) | undefined
) => {
  const [own, setOwn] = useState<boolean>();
  const value = given ?? own ?? fallback;
  const unseen = useRef<boolean | null>(null);
  const set = (next: boolean | ((now: boolean) => boolean)) => {
    const now = applied(next, unseen.current ?? value);
    if (unseen.current === null) {
      queueMicrotask(() => {
        unseen.current = null;
      });
    }
    unseen.current = now;
    if (given === undefined) {
      setOwn(now);
    }
    onChange?.(now);
  };
  /** The value as the next set builds on it: what was set in this task, else the drawn one. */
  const current = () => unseen.current ?? value;
  return [value, set, current] as const;
};
