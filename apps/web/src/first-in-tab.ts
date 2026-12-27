/**
 * Whether this is the first time this tab does what `key` names, which it
 * then remembers in the tab's storage, across loads of the page: for a
 * page that loads itself anew, at most once for each reason
 * (errors/route-error-reason.ts, core/newer-build.ts). False where the tab
 * keeps no storage: no way to tell a second time from a first, so nothing that
 * would repeat is done at all.
 */
export const firstInTab = (key: string): boolean => {
  try {
    if (sessionStorage.getItem(key) !== null) {
      return false;
    }
    sessionStorage.setItem(key, "1");
    return true;
  } catch {
    return false;
  }
};

/** What `notYetInTab` checks the tab's storage keeps with. */
const writableKey = "grasp_storage_writable";

/**
 * Whether this tab has not done what `key` names yet, and can remember it
 * once it has (`rememberInTab`): asked before doing it, which may still
 * not happen (the person stays when the browser asks before leaving),
 * so nothing is remembered yet. False where the tab can't keep it.
 */
export const notYetInTab = (key: string): boolean => {
  try {
    if (sessionStorage.getItem(key) !== null) {
      return false;
    }
    // Written and taken back: storage that reads but can't keep would
    // never remember, so whatever it is for would repeat.
    sessionStorage.setItem(writableKey, "1");
    sessionStorage.removeItem(writableKey);
    return true;
  } catch {
    return false;
  }
};

/** Remembers in the tab that what `key` names was done (`notYetInTab`). */
export const rememberInTab = (key: string): void => {
  try {
    sessionStorage.setItem(key, "1");
  } catch {
    // Checked as writable just before (`notYetInTab`).
  }
};
