/**
 * The compiler's `connector` target: a connector's source, written with
 * `@grasp-os/sdk/connector`, built into the one ES module connect loads
 * into a connector's isolate (connect's connector-isolate.ts), whose
 * fetch handler is the connector's MCP server and nothing else. It is the
 * one build of a connector: connect's build.ts builds the release's with
 * it in Node, and core a connector it generates from a URL in the
 * connector builder's isolate (connector-builder.ts), so the two never
 * drift.
 *
 * A connector imports the SDK's connector entries (`sdkEntries`,
 * connector-imports.ts) and its
 * own files, nothing else: any other import fails its build (GRA-1374).
 * The SDK comes as modules built ahead (build-connectors.ts), under the
 * `connector-isolate` condition and without Zod, which an isolate would
 * evaluate on every call; so a connector's module is the SDK's modules it
 * imports and its own code alone.
 */
import type { build, Message, Plugin } from "esbuild-wasm";

import {
  importRefusalOf,
  importsAsItRuns,
  quoted,
} from "./connector-imports.ts";

/** A path within the connector's folder, normalised, or undefined if it would leave it. */
const withinPackage = (path: string): string | undefined => {
  if (path.startsWith("/") || path.includes("\\")) {
    return undefined;
  }
  const segments: string[] = [];
  for (const segment of path.split("/")) {
    if (segment === "..") {
      if (segments.pop() === undefined) {
        return undefined;
      }
    } else if (segment !== "." && segment !== "") {
      segments.push(segment);
    }
  }
  return segments.includes("node_modules") ? undefined : segments.join("/");
};

/** Most refusals one answer carries, each cut to what core takes. */
const maxRefusals = 50;
const refusalLength = 500;

const isMessage = (item: unknown): item is Message =>
  typeof item === "object" &&
  item !== null &&
  "text" in item &&
  typeof item.text === "string";

/** esbuild's `messages` as refusals: each once, cut to what core takes. */
const refusalsOf = (messages: readonly Pick<Message, "text">[]): string[] =>
  [...new Set(messages.map(({ text }) => text.slice(0, refusalLength)))].slice(
    0,
    maxRefusals
  );

/** esbuild's messages, if `error` is a build failing with them. */
const messagesOf = (error: unknown): Message[] | undefined => {
  const errors: unknown =
    typeof error === "object" && error !== null
      ? Reflect.get(error, "errors")
      : undefined;
  return Array.isArray(errors) ? errors.filter(isMessage) : undefined;
};

/**
 * The SDK's modules (build-connectors.ts): each file of its build by its
 * name, and the file each of `sdkEntries` is. A file imports the others
 * it needs by `./` and their names.
 */
export interface SdkModules {
  entries: Readonly<Record<string, string>>;
  files: Readonly<Record<string, string>>;
}

/** A connector's own files, by path within its folder. */
export interface ConnectorFiles {
  /** The module that exports its connector: `src/index.ts`. */
  entry: string;
  /** The text of its file at `path`, a path within its folder, if it has one. */
  read: (path: string) => string | undefined;
}

/** A connector's module, or why it can't be built. */
export type ConnectorBuild =
  | { ok: true; code: string }
  | { ok: false; refusals: string[] };

/**
 * The isolate's main module: the connector's MCP server as its fetch
 * handler, and nothing else. Its env and context aren't passed on: the
 * connector gets neither.
 */
export const isolateEntry = (entry: string): string =>
  `import connector from ${JSON.stringify(entry)};
export default { fetch: (request) => connector.fetch(request) };
`;

/**
 * Why a connector's built module is refused when it still imports a
 * module: one it would import as it runs (`importsAsItRuns`).
 */
export const importsAsItRunsRefusal =
  "It imports a module as it runs: a connector imports nothing but the SDK and its own files, as it is built.";

/** Every path, as esbuild's filters take it: Go's syntax has no `u` flag. */
// oxlint-disable-next-line require-unicode-regexp
const anything = /.*/;

/** The isolate's main module, which imports the connector's entry. */
const main = "\0connector-main";

/** The namespaces of a connector's own modules and of the SDK's. */
const own = "connector";
const sdk = "sdk";

/** The folder of the file at `path`, with its trailing slash. */
const folderOf = (path: string): string =>
  path.slice(0, path.lastIndexOf("/") + 1);

/**
 * The SDK's file that `path` names: one of its entries, imported by a
 * connector's file, or, imported by one of the SDK's files, another of
 * them by `./` and its name.
 */
const sdkFileOf = (
  { entries, files }: SdkModules,
  path: string,
  fromSdk: boolean
): string | undefined => {
  let file: string | undefined;
  if (fromSdk && path.startsWith("./")) {
    file = path.slice(2);
  } else if (!fromSdk && Object.hasOwn(entries, path)) {
    file = entries[path];
  }
  return file !== undefined && Object.hasOwn(files, file) ? file : undefined;
};

/**
 * Resolves the SDK's entries and the connector's own files alone, and
 * refuses the rest.
 */
const connectorPlugin = (
  { entry, read }: ConnectorFiles,
  sdkModules: SdkModules
): Plugin => ({
  name: "connector",
  setup: (builder) => {
    builder.onResolve(
      { filter: anything },
      ({ path, importer, kind, namespace }) => {
        if (kind === "entry-point") {
          return { path: main, namespace: own };
        }
        if (importer === main) {
          return { path: entry, namespace: own };
        }
        const sdkFile = sdkFileOf(sdkModules, path, namespace === sdk);
        if (sdkFile !== undefined) {
          return { path: sdkFile, namespace: sdk };
        }
        const inside =
          namespace === own && (path.startsWith("./") || path.startsWith("../"))
            ? withinPackage(`${folderOf(importer)}${path}`)
            : undefined;
        if (inside === undefined || read(inside) === undefined) {
          return { errors: [{ text: importRefusalOf(importer, path) }] };
        }
        return { path: inside, namespace: own };
      }
    );
    builder.onLoad({ filter: anything, namespace: sdk }, ({ path }) => ({
      contents: sdkModules.files[path],
      loader: "js",
    }));
    builder.onLoad({ filter: anything, namespace: own }, ({ path }) => {
      if (path === main) {
        return { contents: isolateEntry(entry), loader: "js" };
      }
      const contents = read(path);
      if (contents === undefined) {
        return { errors: [{ text: `${quoted(path)} isn't among its files` }] };
      }
      return { contents, loader: path.endsWith(".ts") ? "ts" : "js" };
    });
  },
});

/**
 * Builds the connector of `files` into one ES module, with `sdkModules`
 * (build-connectors.ts) as the SDK's entries, by `esbuild`'s `build`,
 * which its caller started.
 */
export const buildConnector = async (
  files: ConnectorFiles,
  sdkModules: SdkModules,
  esbuild: typeof build
): Promise<ConnectorBuild> => {
  if (
    withinPackage(files.entry) !== files.entry ||
    files.read(files.entry) === undefined
  ) {
    return {
      ok: false,
      refusals: [`${quoted(files.entry)} isn't among its files`],
    };
  }
  try {
    const result = await esbuild({
      entryPoints: [main],
      bundle: true,
      format: "esm",
      platform: "neutral",
      target: "es2022",
      minify: true,
      write: false,
      logLevel: "silent",
      plugins: [connectorPlugin(files, sdkModules)],
    });
    const [output, ...rest] = result.outputFiles;
    if (output === undefined || rest.length > 0) {
      return { ok: false, refusals: ["It didn't build into one module"] };
    }
    // What esbuild only warns of is refused too, and so is an import it
    // left in the module: an `import()` of a computed value, which no
    // resolver sees.
    const refusals = [
      ...refusalsOf(result.warnings),
      ...(importsAsItRuns(output.text) ? [importsAsItRunsRefusal] : []),
    ];
    return refusals.length === 0
      ? { ok: true, code: output.text }
      : { ok: false, refusals };
  } catch (error) {
    // esbuild fails a build with its messages; anything else is thrown on.
    const messages = messagesOf(error);
    if (messages === undefined) {
      throw error;
    }
    return { ok: false, refusals: refusalsOf(messages) };
  }
};
