import { useSyncExternalStore } from "react";

/** How often the time is read again. */
export const minuteMs = 60_000;

/** The time as last read, outside any render. */
let now = new Date();

/** Each component that shows it, told when it is read again. */
const listeners = new Set<() => void>();

/** Ends the one timer and the one listener, while anyone shows the time. */
let stop: (() => void) | undefined;

/** Reads the time again, and tells everyone who shows it if it moved. */
const readAgain = (): void => {
  const next = Date.now();
  if (next === now.getTime()) {
    return;
  }
  now = new Date(next);
  for (const listener of listeners) {
    listener();
  }
};

/** Reads it again at once when the page is seen again: a tab come back to, or a laptop woken. */
const onVisible = (): void => {
  if (document.visibilityState === "visible") {
    readAgain();
  }
};

/**
 * Adds `listener`, reading the time again: a component that mounts while
 * others show it gets it now, not as last read, and those already
 * mounted move on with it. The first one starts one timer for every
 * component and the page's visibility listener; the last one to leave
 * ends both.
 */
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  if (stop === undefined) {
    const timer = setInterval(readAgain, minuteMs);
    document.addEventListener("visibilitychange", onVisible);
    stop = () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }
  readAgain();
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      stop?.();
      stop = undefined;
    }
  };
};

const snapshot = (): Date => now;

/**
 * The time now, read as the first component showing it mounts, again
 * each minute after, and at once when the page is seen again, never
 * while one renders: for words such as "3 days" or "in 20 minutes" that
 * move on while the page stays open. One timer serves every component.
 */
export const useMinute = (): Date =>
  useSyncExternalStore(subscribe, snapshot, snapshot);

const daySnapshot = (): number =>
  new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();

/** Share the minute clock without redrawing every message until the day changes. */
export const useToday = (): Date =>
  new Date(useSyncExternalStore(subscribe, daySnapshot, daySnapshot));
