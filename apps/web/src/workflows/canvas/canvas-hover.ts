import { useSyncExternalStore } from "react";

// What a builder points at on the canvas: a step's card, or a line. The
// lines it joins light up and the rest go quiet, a step's menu shows on
// its card, a line's `+` on it. Kept outside React's state, so pointing
// re-renders only what reads it, never the whole drawing.

/** What is pointed at: a card (its step and its block), a line, a card carried, or nothing. */
export interface Hovered {
  readonly stage?: string;
  readonly step?: string;
  readonly line?: string;
  /** The step carried to another place in its list, and the one it is over. */
  readonly carried?: string;
  readonly over?: string;
}

/** The canvas's one store of what is pointed at. */
export interface HoverStore {
  get: () => Hovered | null;
  set: (next: Hovered | null) => void;
  /** Leaves `was` only if it is still what is pointed at. */
  leave: (was: Hovered) => void;
  subscribe: (listener: () => void) => () => void;
}

const sameHover = (one: Hovered | null, other: Hovered | null): boolean =>
  one === other ||
  (one !== null &&
    other !== null &&
    one.stage === other.stage &&
    one.step === other.step &&
    one.line === other.line &&
    one.carried === other.carried &&
    one.over === other.over);

/** A store of what is pointed at, nothing at first. */
export const createHover = (): HoverStore => {
  let value: Hovered | null = null;
  const listeners = new Set<() => void>();
  const set = (next: Hovered | null) => {
    if (sameHover(value, next)) {
      return;
    }
    value = next;
    for (const listener of listeners) {
      listener();
    }
  };
  return {
    get: () => value,
    set,
    leave: (was) => {
      if (sameHover(value, was)) {
        set(null);
      }
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
};

/**
 * What `select` reads of what is pointed at: a string or a flag, so a
 * reader re-renders only when its answer changes.
 */
export const useHovered = <T extends string | boolean | null>(
  store: HoverStore,
  select: (hovered: Hovered | null) => T
): T =>
  useSyncExternalStore(
    store.subscribe,
    () => select(store.get()),
    () => select(null)
  );
