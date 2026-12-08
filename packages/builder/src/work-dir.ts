import { existsSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";

/**
 * `workDir`, ready for builds: refused where a `node_modules` above it
 * could reach into a build, and emptied of what builds of a run before
 * left behind.
 */
export const readyWorkDir = (workDir: string): string => {
  const resolved = path.resolve(workDir);
  for (let dir = path.dirname(resolved); ; dir = path.dirname(dir)) {
    if (existsSync(path.join(dir, "node_modules"))) {
      throw new Error(
        `${dir} has a node_modules folder, which builds in ${resolved} would reach`
      );
    }
    if (dir === path.dirname(dir)) {
      break;
    }
  }
  for (const name of readdirSync(resolved)) {
    if (name.startsWith("build-")) {
      rmSync(path.join(resolved, name), { recursive: true, force: true });
    }
  }
  return resolved;
};
