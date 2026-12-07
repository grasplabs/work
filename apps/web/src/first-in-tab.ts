/**
 * Whether this is the first time this tab does what `key` names, which it
 * then remembers in the tab's storage, across loads of the page: for a
 * page that loads itself anew, at most once for each reason
 * (route-error-reason.ts, newer-build.ts). False where the tab keeps no
 * storage: no way to tell a second time from a first, so nothing that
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
