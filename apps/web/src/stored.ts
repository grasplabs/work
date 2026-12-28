// What the web keeps in this browser's storage under a prefix of its own,
// forgotten all at once.

/** Whether this page forgot typed text as its session ended (`stopTypedWrites`). */
let typedStopped = false;

/**
 * This page forgot typed text as its session ended: from now on it writes
 * nobody's typed text (chat/composer/drafts.ts, onboarding/kept.ts), whatever
 * it still runs before it loads again (core/core-connection.ts `end`,
 * `signOut`). Never undone: a page whose session ended only loads again.
 */
export const stopTypedWrites = (): void => {
  typedStopped = true;
};

/** Whether this page may still write typed text (`stopTypedWrites`). */
export const writesTyped = (): boolean => !typedStopped;

/**
 * Forgets every key of `storage` under `prefix`, but those `keeps` says
 * stay. Storage that refuses kept nothing to forget.
 */
export const forgetStoredUnder = (
  storage: () => Storage,
  prefix: string,
  keeps: (key: string) => boolean = () => false
): void => {
  try {
    const store = storage();
    const keys = Array.from(
      { length: store.length },
      (_, index) => store.key(index) ?? ""
    ).filter((key) => key.startsWith(prefix) && !keeps(key));
    for (const key of keys) {
      store.removeItem(key);
    }
  } catch {
    // Storage refused: nothing was kept.
  }
};

/**
 * Whose of what this browser keeps per person goes: everyone's (none
 * named), one person's (`of`), or everyone's but one person's (`but`).
 */
export type Whose = { of: string } | { but: string } | undefined;

/**
 * Whether a key goes, as `whose` says: `owns` tells whether a key is
 * `userId`'s.
 */
export const keyGoes =
  (whose: Whose, owns: (key: string, userId: string) => boolean) =>
  (key: string): boolean => {
    if (whose === undefined) {
      return true;
    }
    return "of" in whose ? owns(key, whose.of) : !owns(key, whose.but);
  };
