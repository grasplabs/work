import { useSyncExternalStore } from "react";

// The page banners this person closed (page-banner.tsx), by their cause:
// kept in this browser (local storage), as the chat's layout is
// (chat-layout.ts), so a closed banner stays closed across pages and
// reloads while its cause lasts, or until they sign out
// (core/core-connection.ts `forgetSignedOut`). Once a page sees the cause gone,
// the mark goes too, so the cause's next occurrence shows again.

const storageKey = "grasp.banners.closed";

/** The causes kept in this browser now; none said when it can't be read. */
const read = (): ReadonlySet<string> | undefined => {
  try {
    const raw: unknown = JSON.parse(localStorage.getItem(storageKey) ?? "[]");
    return new Set(
      Array.isArray(raw)
        ? raw.filter((cause): cause is string => typeof cause === "string")
        : []
    );
  } catch {
    // A private window may refuse storage, or what was kept is unreadable.
    return undefined;
  }
};

let closed: ReadonlySet<string> | undefined;
/** Whether the browser refused the last write: `closed` then knows more than it. */
let unkept = false;

const current = (): ReadonlySet<string> => {
  closed ??= read() ?? new Set();
  return closed;
};

/** Read anew before a change, as another tab may have closed one meanwhile. */
const latest = (): ReadonlySet<string> =>
  unkept ? current() : (read() ?? current());

const listeners = new Set<() => void>();

const keep = (next: ReadonlySet<string>): void => {
  closed = next;
  try {
    localStorage.setItem(storageKey, JSON.stringify([...next]));
    unkept = false;
  } catch {
    unkept = true;
    // See `read`: it lasts until the page reloads.
  }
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

/** Keeps the banner of `cause` closed for this person, in this browser. */
export const closeBanner = (cause: string): void => {
  keep(new Set([...latest(), cause]));
};

/** Forgets that the banner of `cause` was closed: its cause is gone, so its next occurrence shows. */
export const forgetClosedBanner = (cause: string): void => {
  if (current().has(cause)) {
    keep(new Set([...latest()].filter((each) => each !== cause)));
  }
};

/** Forgets every banner closed here: whoever closed them signed out. */
export const forgetClosedBanners = (): void => {
  keep(new Set());
};

/** Whether this person closed the banner of `cause`. */
export const useBannerClosed = (cause: string): boolean =>
  useSyncExternalStore(subscribe, () => current().has(cause));
