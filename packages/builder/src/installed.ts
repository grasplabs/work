import { existsSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

/**
 * Package `name`'s folder, as `from` finds it: in the folders Node looks
 * in for it, as one whose exports name no package.json (Lightning CSS)
 * can't be resolved by that.
 */
export const folderOf = (from: string, name: string): string => {
  const found = (
    createRequire(path.join(from, "package.json")).resolve.paths(name) ?? []
  )
    .map((folder) => path.join(folder, name))
    .find((folder) => existsSync(path.join(folder, "package.json")));
  if (found === undefined) {
    throw new Error(`${name} isn't installed`);
  }
  return realpathSync(found);
};
