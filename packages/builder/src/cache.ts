/**
 * Room in the store for a fetch that needs it: the packages kept for other
 * builds, cleared least recently used first (each use touches a folder's
 * `complete` marker, store.ts), never one a request in the builder uses
 * now. Lock layouts go first, as they are rebuilt from the versions in a
 * moment, then versions; each batch is deleted as the store's user, the
 * fetch waiting (it holds no build's turn), until there is room or nothing
 * is left to clear.
 */
import { stat, readdir } from "node:fs/promises";
import path from "node:path";

import type { BuildPlace } from "./build.ts";
import { deletedNow } from "./discard.ts";

/** A folder the store keeps, with when it was last used. */
interface Kept {
  at: string;
  used: number;
}

/** The complete folders `depth` levels under `dir`, each with when it was last used. */
const keptUnder = async (dir: string, depth: number): Promise<Kept[]> => {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    return [];
  }
  const found = await Promise.all(
    names.map(async (name): Promise<Kept[]> => {
      const at = path.join(dir, name);
      if (depth > 1) {
        return await keptUnder(at, depth - 1);
      }
      try {
        const marker = await stat(path.join(at, "complete"));
        return [{ at, used: marker.mtimeMs }];
      } catch {
        return [];
      }
    })
  );
  return found.flat();
};

/** Folders cleared at once, between looks at the disk. */
const batch = 32;

/**
 * The least recently used packages `place`'s store keeps cleared, none in
 * `inUse`, until `enough` says there is room; whether any was cleared.
 */
export const clearRoom = async (
  place: BuildPlace,
  inUse: ReadonlySet<string>,
  enough: () => Promise<boolean>
): Promise<boolean> => {
  const byAge = (kept: Kept[]): string[] =>
    kept
      .filter((each) => !inUse.has(each.at))
      .toSorted((a, b) => a.used - b.used)
      .map((each) => each.at);
  const order = [
    ...byAge(await keptUnder(path.join(place.storeDir, "locks"), 1)),
    ...byAge(await keptUnder(path.join(place.storeDir, "files"), 3)),
  ];
  let any = false;
  for (let at = 0; at < order.length; at += batch) {
    // oxlint-disable-next-line no-await-in-loop -- one batch, then a look at the disk
    await deletedNow(order.slice(at, at + batch), place.storeUser);
    any = true;
    // oxlint-disable-next-line no-await-in-loop -- as above
    if (await enough()) {
      return true;
    }
  }
  return any;
};
