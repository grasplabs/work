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

/** A package's name without its scope, which npm names its command by. */
const unscoped = (name: string): string => name.replace(/^@[^/]+\//u, "");

/**
 * The script of `name`'s command `command` (the package's own by default),
 * as its package declares it, resolved from the module at `from`. A `bin`
 * that is one script is the package's own command, as npm reads it.
 */
export const packageBin = (
  from: string | URL,
  name: string,
  command = unscoped(name)
): string => {
  const file = createRequire(from).resolve(`${name}/package.json`);
  const { bin } = manifest.parse(JSON.parse(readFileSync(file, "utf-8")));
  const commands = typeof bin === "string" ? { [unscoped(name)]: bin } : bin;
  const script = Object.hasOwn(commands, command)
    ? commands[command]
    : undefined;
  if (script === undefined) {
    throw new Error(`${name} has no command ${command}`);
  }
  return path.join(path.dirname(file), script);
};
