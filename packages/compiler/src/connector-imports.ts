// What a connector imports besides its own files: the SDK's connector
// entries, and nothing else (GRA-1374); and what its built module imports
// as it runs, read without building it. Apart from the `connector` target
// (connector.ts), so core can name the entries for a connector's type
// check (connector-check.ts), and connect can check a client's connector
// before it loads it (connect's src/connectors/client-connectors.ts), without
// the bundler.
import { parse } from "es-module-lexer/js";

/** What a connector is written with. */
export const sdkConnector = "@grasp-os/sdk/connector";

/**
 * The readers of standard formats a connector may import too (HTML, XML,
 * zip): an entry of its own, so only a connector that imports it carries
 * their parsers.
 */
const sdkFormats = "@grasp-os/sdk/connector/formats";

/** What a connector imports, besides its own files. */
export const sdkEntries: readonly string[] = [sdkConnector, sdkFormats];

/**
 * Text a connector supplies (an import's specifier, a file's name, a
 * recorded value, a name it gives), as a build's message holds it: one
 * JSON string, so none of it starts a line of CI's log, where a runner
 * reads a line that starts with `::` as a workflow command.
 */
export const quoted = (text: string): string => JSON.stringify(text);

/** Why `importer`, a connector's file, may not import `source`. */
export const importRefusalOf = (importer: string, source: string): string =>
  `${quoted(importer)} imports ${quoted(source)}: a connector imports ${sdkEntries.join(" or ")} and its own files, nothing else.`;

/**
 * Whether `code`, a connector's built module, imports a module as it runs:
 * an import its build left in it, static or an `import()`, of a computed
 * value too, which no resolver sees. Throws on code the lexer can't read.
 */
export const importsAsItRuns = (code: string): boolean => {
  const [imports] = parse(code);
  return imports.some(({ type }) => type !== "import-meta");
};
