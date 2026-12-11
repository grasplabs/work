import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";

/**
 * `workDir`, ready for builds: refused where a `node_modules` above it
 * could reach into a build, or where a folder can't be made in it (which
 * every build does), in plain words naming the setting it comes from
 * (`setting`); and emptied of what builds of a run before left behind.
 */
export const prepareWorkDir = (
  workDir: string,
  setting = "WORK_DIR"
): string => {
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
  try {
    rmSync(mkdtempSync(path.join(resolved, "probe-")), { recursive: true });
  } catch (error) {
    const code =
      error instanceof Error && "code" in error ? String(error.code) : "";
    throw new Error(
      `The package builder can't make folders in ${resolved} (${setting}${code === "" ? "" : `: ${code}`}). Give it a folder it may write in.`,
      { cause: error }
    );
  }
  for (const name of readdirSync(resolved)) {
    if (name.startsWith("build-")) {
      rmSync(path.join(resolved, name), { recursive: true, force: true });
    }
  }
  return resolved;
};
