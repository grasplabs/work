import { forgetStoredUnder } from "../stored.ts";

// The stills of Souls' heads (stills.ts) this browser keeps, so that a head is
// there from the first paint. They are only pictures: they give way to what a
// person typed and didn't send (chat/drafts.ts), and go when the person signs out.

/** Every still's key begins with it; another number once heads are drawn otherwise. */
const prefix = "grasp-soul-head-1:";
const known = new Map<string, string>();

/** Forgets those in the browser's storage. */
export const forgetStills = (): void => {
  forgetStoredUnder(() => localStorage, prefix);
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

const store = (name: string, picture: string): boolean => {
  try {
    localStorage.setItem(prefix + name, picture);
    return true;
  } catch {
    return false;
  }
};

/** Keeps it for this page, and with `stays` in the browser's storage too. */
export const keepStill = (
  name: string,
  picture: string,
  stays: boolean
): void => {
  known.set(name, picture);
  if (stays && !store(name, picture)) {
    // Full, or none at all: the others give way, and it is tried once more.
    forgetStills();
    store(name, picture);
  }
};
