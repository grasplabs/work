import { useSyncExternalStore } from "react";

// The page banners this person closed (page-banner.tsx), by their cause:
// kept in this browser (local storage), as the chat's layout is
// (chat-layout.ts), so a closed banner stays closed across pages and
// reloads, and a banner with a new cause shows.

const storageKey = "grasp.banners.closed";

const read = (): ReadonlySet<string> => {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    return new Set(
      Array.isArray(raw)
        ? raw.filter((cause): cause is string => typeof cause === "string")
        : []
    );
  } catch {
    // A private window may refuse storage, or what was kept is unreadable.
    return new Set();
  }
};

let closed: ReadonlySet<string> | undefined;

const current = (): ReadonlySet<string> => {
  closed ??= read();
  return closed;
};

const listeners = new Set<() => void>();

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** Keeps the banner of `cause` closed for this person, in this browser. */
export const closeBanner = (cause: string): void => {
  closed = new Set([...current(), cause]);
  try {
    localStorage.setItem(storageKey, JSON.stringify([...closed]));
  } catch {
    // See `read`: it stays closed until the page reloads.
  }
  for (const listener of listeners) {
    listener();
  }
};

/** Whether this person closed the banner of `cause`. */
export const useBannerClosed = (cause: string): boolean =>
  useSyncExternalStore(subscribe, () => current().has(cause));
