/**
 * A package's own command, to run with this Node:
 *
 *   spawn(process.execPath, [packageBin(import.meta.url, "wrangler"), "dev"])
 *
 * rather than `spawn("wrangler", …)`, which on Windows finds no command:
 * there the package manager's shims are `.cmd` files, which only a shell
 * starts, and a shell would read the arguments again.
 */
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { z } from "zod";

const manifest = z.object({
  bin: z.union([z.string(), z.record(z.string(), z.string())]),
});

/**
 * The script of `name`'s command `command` (its own name by default), as
 * its package declares it, resolved from the module at `from`.
 */
export const packageBin = (
  from: string | URL,
  name: string,
  command = name
): string => {
  const file = createRequire(from).resolve(`${name}/package.json`);
  const { bin } = manifest.parse(JSON.parse(readFileSync(file, "utf-8")));
  const script = typeof bin === "string" ? bin : bin[command];
  if (script === undefined) {
    throw new Error(`${name} has no command ${command}`);
  }
  return path.join(path.dirname(file), script);
};
