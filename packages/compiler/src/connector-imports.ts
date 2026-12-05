/**
 * What a connector's built module imports, read without building it: in
 * a module of its own, so connect, which checks a client's connector
 * before it loads it (connect's src/client-connectors.ts), takes this
 * and not the package builder the `connector` target imports.
 */
import { parse } from "es-module-lexer/js";

/**
 * Whether `code`, a connector's built module, imports a module as it runs:
 * an import its build left in it, static or an `import()`, of a computed
 * value too, which no resolver sees. Throws on code the lexer can't read.
 */
export const importsAsItRuns = (code: string): boolean => {
  const [imports] = parse(code);
  return imports.some(({ type }) => type !== "import-meta");
};
