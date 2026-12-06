// What the web keeps in this browser's storage under a prefix of its own,
// forgotten all at once.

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
