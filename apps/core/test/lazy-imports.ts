/**
 * The modules core imports lazily, as the test setup loads them before any
 * object runs (start-each-file.ts): read from core's source at each run,
 * so a lazy import added or removed needs no list kept by hand.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { parseSync } from "oxc-parser";

const srcDir = path.join(import.meta.dirname, "../src");

/** A string literal's text, if `code` is one. */
const literalOf = (code: string): string | undefined =>
  /^(?<quote>["'])(?<text>[^"'\\]*)\k<quote>$/u.exec(code.trim())?.groups?.text;

/**
 * Every module core's source imports with `import("…")`, named as the
 * setup file imports it: a relative one from the test directory
 * (`../src/…`), any other as written (a package, `#blueprints`). An
 * `import()` of anything but a string literal names no module of core's
 * own (the code core writes for an isolate builds its own).
 */
export const lazyImports = (): string[] => {
  const found = new Set<string>();
  for (const entry of readdirSync(srcDir, {
    recursive: true,
    withFileTypes: true,
  })) {
    if (
      !entry.isFile() ||
      !entry.name.endsWith(".ts") ||
      entry.name.endsWith(".d.ts")
    ) {
      continue;
    }
    const file = path.join(entry.parentPath, entry.name);
    const source = readFileSync(file, "utf-8");
    for (const { moduleRequest } of parseSync(file, source).module
      .dynamicImports) {
      const specifier = literalOf(
        source.slice(moduleRequest.start, moduleRequest.end)
      );
      if (specifier === undefined) {
        continue;
      }
      found.add(
        specifier.startsWith(".")
          ? path
              .relative(
                import.meta.dirname,
                path.resolve(path.dirname(file), specifier)
              )
              .split(path.sep)
              .join("/")
          : specifier
      );
    }
  }
  return [...found].toSorted();
};

// Run by core's global setup in a Node process of its own
// (global-setup.ts `lazyImportsInNode`): the list, as JSON.
if (import.meta.main) {
  process.stdout.write(JSON.stringify(lazyImports()));
}
