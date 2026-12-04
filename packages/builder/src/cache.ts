/**
 * Room in the store: every package kept for other builds that no request
 * in the builder uses, cleared. Each is checked against what is in use
 * and moved aside in one step (`inUse` is asked then, not before), so a
 * request that arrives meanwhile never builds from one being deleted;
 * then deleted in the background as the store's user, `deleting` ending
 * when it is.
 */
import { readdirSync } from "node:fs";
import path from "node:path";

import type { BuildPlace } from "./build.ts";
import { trashOf } from "./build.ts";
import { emptyTrash, movedAside } from "./discard.ts";

/** The folders `depth` levels under `dir`. */
const foldersUnder = (dir: string, depth: number): string[] => {
  let names: string[] = [];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  return names.flatMap((name) =>
    depth > 1
      ? foldersUnder(path.join(dir, name), depth - 1)
      : [path.join(dir, name)]
  );
};

/** Every package `place`'s store keeps that `inUse` doesn't name, cleared. */
export const cleared = (
  place: BuildPlace,
  inUse: () => ReadonlySet<string>
): { deleting: Promise<unknown> } => {
  const trash = trashOf(place).store;
  for (const at of [
    ...foldersUnder(path.join(place.storeDir, "locks"), 1),
    ...foldersUnder(path.join(place.storeDir, "files"), 3),
  ]) {
    if (!inUse().has(at)) {
      movedAside(at, trash, place.storeUser);
    }
  }
  return emptyTrash(trash, place.storeUser);
};
