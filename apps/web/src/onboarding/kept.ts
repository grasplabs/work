// What this browser keeps of an admin's setup (routes/setup.tsx), by
// account: how far they went, the message they wrote to their employees
// and what they settled, and the lines said on its steps
// (step-voice.tsx). Their own words, left on a computer others may use:
// forgotten when they sign out here or elsewhere, are removed, or someone
// else signs in (core-connection.ts `end`); a session that merely ran out
// keeps them for its person, and anyone else's sign-in forgets them.

import { storeOverStills } from "../souls/kept-stills.ts";
import { forgetStoredUnder, goes, writesTyped } from "../stored.ts";
import type { Whose } from "../stored.ts";

/** Where a kept setup's key starts: its account's id follows. */
const keptPrefix = "grasp.setup.";

/** Where this browser keeps the setup of `userId`. */
export const keptKey = (userId: string): string => `${keptPrefix}${userId}`;

/** Where this browser keeps the lines said on `userId`'s steps. */
export const keptLinesKey = (userId: string): string =>
  keptKey(`lines.${userId}`);

/**
 * Keeps `value` at `key` (`keptKey`, `keptLinesKey`): not once this page's
 * session ended (stored.ts `stopTypedWrites`), whatever still runs on it.
 */
export const writeKept = (key: string, value: unknown): void => {
  if (!writesTyped()) {
    return;
  }
  // Storage refused, or full: kept only while the page is open.
  storeOverStills(key, JSON.stringify(value));
};

/** Forgets the setups this browser keeps of the accounts `whose` names. */
export const forgetKeptSetups = (whose?: Whose): void => {
  const forgets = goes(
    whose,
    (key, userId) => key === keptKey(userId) || key === keptLinesKey(userId)
  );
  forgetStoredUnder(
    () => localStorage,
    keptPrefix,
    (key) => !forgets(key)
  );
};
