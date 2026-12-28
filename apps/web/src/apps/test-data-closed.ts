import { forgetStoredUnder } from "../stored.ts";

// Which notice of an App's emptied test data (test-data.tsx) the person
// closed, kept in this browser alone, by App: a convenience, forgotten
// when the session ends (core/core-connection.ts), as which Apps someone
// works on is theirs.

const prefix = "grasp:test-data-emptied:";

/** Where this browser keeps the last notice closed for `app`. */
const closedKey = (app: string): string => `${prefix}${app}`;

/** Whether the notice `id` of `app` was closed in this browser. */
export const isClosed = (app: string, id: string): boolean => {
  try {
    return localStorage.getItem(closedKey(app)) === id;
  } catch {
    return false;
  }
};

/** Remembers that the notice `id` of `app` was closed, in this browser. */
export const close = (app: string, id: string): void => {
  try {
    localStorage.setItem(closedKey(app), id);
  } catch {
    // No storage: it shows again on the next visit.
  }
};

/** Forgets every App's closed notice: the session ended. */
export const forgetClosedNotices = (): void => {
  forgetStoredUnder(() => localStorage, prefix);
};
