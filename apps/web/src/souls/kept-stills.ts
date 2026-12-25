import { forgetStoredUnder } from "../stored.ts";

// The stills of Souls' heads (stills.ts) this browser keeps, so that a head is
// there from the first paint. They are only pictures: they give way to what a
// person typed (`storeOverStills`), and go when the person signs out.

/** Every still's key begins with it, those of heads as they were drawn before too. */
const everyStill = "grasp-soul-head-";
/** Those of heads as they are drawn now: another number once they are drawn otherwise. */
const prefix = `${everyStill}2:`;
const known = new Map<string, string>();

/** Forgets those in the browser's storage. */
export const forgetStills = (): void => {
  forgetStoredUnder(() => localStorage, everyStill);
};

export const keptStill = (name: string): string | undefined => {
  const here = known.get(name);
  if (here !== undefined) {
    return here;
  }
  try {
    const stored = localStorage.getItem(prefix + name);
    if (stored !== null) {
      known.set(name, stored);
      return stored;
    }
  } catch {
    // No storage: drawn again each visit.
  }
  return undefined;
};

const stores = (key: string, value: string): boolean => {
  try {
    localStorage.setItem(key, value);
    return true;
  } catch {
    return false;
  }
};

/**
 * Keeps `value` at `key` in the browser's storage; where that is full, the
 * stills give way and it is tried once more. Whether it is kept.
 */
export const storeOverStills = (key: string, value: string): boolean => {
  if (stores(key, value)) {
    return true;
  }
  forgetStills();
  return stores(key, value);
};

/** Keeps it for this page, and with `stays` in the browser's storage too. */
export const keepStill = (
  name: string,
  picture: string,
  stays: boolean
): void => {
  known.set(name, picture);
  if (stays) {
    storeOverStills(prefix + name, picture);
  }
};
