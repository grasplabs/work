import { useSyncExternalStore } from "react";

/** What Stephen tells about in the guide: it lights up where it stands. */
export type Point = "answer" | "transcript" | "time";

let pointing: Point | null = null;
const listeners = new Set<() => void>();

export const pointAt = (what: Point | null): void => {
  pointing = what;
  for (const listener of listeners) {
    listener();
  }
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

export const usePointedAt = (what: Point): boolean =>
  useSyncExternalStore(
    subscribe,
    () => pointing === what,
    () => false
  );
