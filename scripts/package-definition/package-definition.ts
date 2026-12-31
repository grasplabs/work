/**
 * Packages a definition package, as core's `apps.exportPackage` exports it,
 * into a standalone project to build outside Grasp
 * (package-definition-lib.ts).
 *
 * Usage: vp run package:definition --package <file.json> --out <dir>
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import { PackagingError, packageProject } from "./package-definition-lib.ts";

const ROOT = path.join(import.meta.dirname, "../..");

const { values: args } = parseArgs({
  options: {
    package: { type: "string" },
    out: { type: "string" },
  },
});
if (args.package === undefined || args.out === undefined) {
  throw new Error("--package <file.json> and --out <dir> are required");
}

const packageText = readFileSync(path.resolve(args.package), "utf-8");
let pkg: unknown;
try {
  pkg = JSON.parse(packageText);
} catch {
  throw new PackagingError("The --package file isn't JSON.");
}

const written = await packageProject({
  package: pkg,
  out: path.resolve(args.out),
  repo: ROOT,
  commit: execFileSync("git", ["rev-parse", "HEAD"], {
    cwd: ROOT,
    encoding: "utf-8",
  }).trim(),
});
process.stdout.write(
  `Wrote ${written.length} files to ${path.resolve(args.out)}.\n`
);
