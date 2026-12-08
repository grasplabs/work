/**
 * The entries an App takes of a lock laid out by the store (store.ts),
 * bundled with Rolldown for a page or an App's server: each entry built
 * down to the names the App takes of it, the code they share split into
 * chunks.
 *
 * Each entry starts from a module standing in for it that imports it and
 * re-exports the names the App takes (`entryModuleOf`), so Rolldown's own
 * tree shaking cuts the entry down; one taken whole is the entry itself,
 * or for a CommonJS one, its namespace as `"*"`.
 *
 * An entry that turns out not to export a name the App takes is built
 * again without it, for the App's own check to refuse the import. A build
 * that fails is told apart entry by entry, each alone, so only the
 * entries that can't build are refused and the rest build together.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

import {
  entryLoads,
  entryPackage,
  kitPeers,
  packageChunkPrefix,
  packageFileName,
  tooLargeSentence,
  tooLargeTogetherSentence,
  wholeEntry,
} from "@grasp-os/shared/packages";
import type { PackageBuildAnswer } from "@grasp-os/shared/packages";
import { build } from "rolldown";
import type { Plugin } from "rolldown";
import { esmExternalRequirePlugin } from "rolldown/plugins";
import { parseSync } from "rolldown/utils";

import { asciiJson } from "./ascii-json.ts";
import { graspPlugin } from "./plugin.ts";
import { conditionsOf } from "./settings.ts";
import type { BuilderLimits, BuildTarget } from "./settings.ts";
import { isSystemError } from "./store.ts";

/** The id of the module standing in for entry `entry`. */
const entryPrefix = "\0grasp-entry:";

const quoted = (text: string): string => JSON.stringify(text);

/** The module standing in for `entry`, taking `names` of it (CommonJS or not). */
const entryModuleOf = (
  entry: string,
  names: readonly string[],
  commonJs: boolean
): string => {
  const named = names.filter(
    (name) => name !== wholeEntry && name !== entryLoads
  );
  return [
    `import ${quoted(entry)};`,
    ...(named.length > 0
      ? [
          `export { ${named.map((name) => `${quoted(name)} as ${quoted(name)}`).join(", ")} } from ${quoted(entry)};`,
        ]
      : []),
    ...(names.includes(wholeEntry) && commonJs
      ? [`export * as ${quoted(wholeEntry)} from ${quoted(entry)};`]
      : []),
  ].join("\n");
};

/** `value[key]` where `value` is an object, else undefined. */
const field = (value: unknown, key: string): unknown =>
  typeof value === "object" && value !== null
    ? Reflect.get(value, key)
    : undefined;

/**
 * Whether module `file` is CommonJS, as Rolldown tells (its
 * `ModuleInfo.inputFormat`): by its extension, then the nearest
 * package.json's `type`, then whether it has `import` or `export`
 * statements. A JSON or text file is an ES module Rolldown makes of it.
 */
const isCommonJs = (file: string): boolean => {
  if (/\.(?:cjs|cts)$/u.test(file)) {
    return true;
  }
  if (/\.(?:mjs|mts|json|txt)$/u.test(file)) {
    return false;
  }
  for (
    let dir = path.dirname(file);
    dir !== path.dirname(dir);
    dir = path.dirname(dir)
  ) {
    const manifest = path.join(dir, "package.json");
    if (existsSync(manifest)) {
      const parsed: unknown = JSON.parse(readFileSync(manifest, "utf-8"));
      if (field(parsed, "type") === "module") {
        return false;
      }
      break;
    }
  }
  return !parseSync(file, readFileSync(file, "utf-8")).module.hasModuleSyntax;
};

/**
 * What a package's file is, by its extension, where an App can't import
 * it: Rolldown builds JavaScript (and TypeScript), and makes a module of
 * JSON and text; anything else is refused (`fileRefusal`).
 */
const notImported = (file: string): string | undefined => {
  // As Rolldown tells them, by case: `UPPER.JSON` isn't JSON to it.
  const extension = /\.(?<extension>[A-Za-z0-9]+)$/u.exec(path.basename(file))
    ?.groups?.extension;
  if (
    extension === undefined ||
    /^(?:[cm]?[jt]sx?|json|txt)$/u.test(extension)
  ) {
    return undefined;
  }
  const kinds: Record<string, string> = {
    css: "a stylesheet",
    wasm: "WebAssembly",
    node: "a native Node.js addon",
    svg: "an image",
    png: "an image",
    jpg: "an image",
    jpeg: "an image",
    gif: "an image",
    webp: "an image",
    avif: "an image",
    ico: "an image",
  };
  return kinds[extension.toLowerCase()] ?? `a .${extension} file`;
};

/**
 * Why `entry` can't be imported, by the package file it resolves to
 * (`file`), never by the name it is imported by, so an `exports` alias
 * (`./data` for `./data.json`) is refused as the file is: a kind of file
 * Rolldown doesn't build, before the build, never parsed as code; or,
 * once Rolldown has failed on it (its error's `code`), a JSON file that
 * isn't valid JSON. One sentence each, in place of Rolldown's words.
 */
const fileRefusal = (
  entry: string,
  file: string,
  code?: unknown
): string | undefined => {
  const kind = notImported(file);
  if (kind !== undefined) {
    return `${entry} is ${kind}, which an App can't import from a package.`;
  }
  return code === "JSON_PARSE" && file.endsWith(".json")
    ? `${entry} isn't valid JSON, so an App can't import it.`
    : undefined;
};

/** `value[key]` where it is a string, else "". */
const textOf = (value: unknown, key: string): string => {
  const text = field(value, key);
  return typeof text === "string" ? text : "";
};

/** Rolldown's text with its colours taken out. */
const plain = (text: string): string =>
  // oxlint-disable-next-line no-control-regex -- the escape that starts each colour
  text.replaceAll(/\u001B\[[0-9;]*m/gu, "");

/** What one bundle came to. */
type Bundled =
  | { ok: true; files: Map<string, string>; commonJs: string[] }
  | { ok: false; tooLarge: true }
  | { ok: false; missing: [string, string][] }
  | { ok: false; refusal: string };

/** One Rolldown build of `entries`, each taking its names, from the App's packages at `appDir`. */
const bundleOnce = async (
  appDir: string,
  target: BuildTarget,
  entries: [string, string[]][],
  limits: BuilderLimits
): Promise<Bundled> => {
  const refusals: string[] = [];
  const commonJs = new Set<string>();
  const taken = new Map(entries);
  /** The package file each entry resolves to. */
  const fileOf = new Map<string, string>();
  const importer = path.join(appDir, "app.js");
  const entryPlugin: Plugin = {
    name: "grasp-entries",
    resolveId: {
      order: "pre",
      async handler(source) {
        if (!source.startsWith(entryPrefix)) {
          return null;
        }
        const entry = source.slice(entryPrefix.length);
        const resolved = await this.resolve(entry, importer, {
          kind: "import-statement",
          skipSelf: true,
        });
        if (resolved === null) {
          return this.error(
            `${entry} can't be found among the App's packages.`
          );
        }
        if (!resolved.id.startsWith("\0")) {
          fileOf.set(entry, resolved.id);
        }
        const refusal = fileRefusal(entry, fileOf.get(entry) ?? "");
        if (refusal !== undefined) {
          refusals.push(refusal);
          return this.error(refusal);
        }
        const commonJsEntry =
          !resolved.id.startsWith("\0") && isCommonJs(resolved.id);
        if (commonJsEntry) {
          commonJs.add(entry);
        }
        // Taken whole, an ES module is its own entry: its namespace is the entry's.
        return (taken.get(entry) ?? []).includes(wholeEntry) && !commonJsEntry
          ? resolved
          : { id: source, moduleSideEffects: true };
      },
    },
    load(id) {
      if (!id.startsWith(entryPrefix)) {
        return null;
      }
      const entry = id.slice(entryPrefix.length);
      // JavaScript, whatever the entry's own extension: Rolldown would
      // otherwise take `pkg/data.json`'s stand-in for JSON.
      return {
        code: entryModuleOf(entry, taken.get(entry) ?? [], commonJs.has(entry)),
        moduleType: "js",
      };
    },
  };
  try {
    const { output } = await build({
      input: Object.fromEntries(
        entries.map(([entry]) => [
          packageFileName(entry).slice(0, -".js".length),
          `${entryPrefix}${entry}`,
        ])
      ),
      cwd: appDir,
      platform: "browser",
      // A package's own tsconfig.json says nothing of how it is bundled here.
      tsconfig: false,
      resolve: { conditionNames: conditionsOf[target] },
      transform: { define: { "process.env.NODE_ENV": '"production"' } },
      plugins: [
        entryPlugin,
        graspPlugin(path.dirname(appDir), target, refusals),
        // A page's React is the kit's, never bundled; a CommonJS require
        // of it becomes an import, as a page has no `require`.
        ...(target === "browser"
          ? [esmExternalRequirePlugin({ external: [...kitPeers] })]
          : []),
      ],
      // An import Rolldown can't resolve is an error, never left to fail
      // where the page runs; other warnings say nothing a person acts on.
      onLog: (level, log, handler) => {
        if (log.code === "UNRESOLVED_IMPORT") {
          handler("error", log);
        } else if (level !== "warn" && level !== "info" && level !== "debug") {
          handler(level, log);
        }
      },
      output: {
        format: "esm",
        entryFileNames: "[name].js",
        chunkFileNames: "~[hash].js",
        hashCharacters: "base36",
        minify: true,
      },
      // Kept in memory: the answer is these files.
      write: false,
    });
    const files = new Map<string, string>();
    for (const chunk of output) {
      if (chunk.type === "chunk") {
        // As the answer carries it, in JSON; the whole answer is measured
        // once, as it is printed (process.ts).
        if (asciiJson(chunk.code).length > limits.moduleBytes) {
          return { ok: false, tooLarge: true };
        }
        files.set(chunk.fileName, chunk.code);
      }
    }
    return { ok: true, files, commonJs: [...commonJs].toSorted() };
  } catch (error) {
    // The machine's (a full disk, too many open files): the build's
    // process answers for it, never as the package's refusal.
    if (isSystemError(error)) {
      throw error;
    }
    const listed = field(error, "errors");
    const logs: unknown[] = Array.isArray(listed) ? listed : [error];
    const missing = logs.flatMap((log): [string, string][] => {
      const message = plain(textOf(log, "message"));
      // A JSON or text module's log names its importer only in its frame.
      const framed = /grasp-entry:(?<entry>[^\s:]+):\d+:\d+/u.exec(message)
        ?.groups?.entry;
      const id =
        textOf(log, "id") ||
        (framed === undefined ? "" : `${entryPrefix}${framed}`);
      const name =
        /^(?:\[MISSING_EXPORT\] )?"(?<name>[^"]+)" is not exported by/u.exec(
          message
        )?.groups?.name;
      return field(log, "code") === "MISSING_EXPORT" &&
        id.startsWith(entryPrefix) &&
        name !== undefined
        ? [[id.slice(entryPrefix.length), name]]
        : [];
    });
    if (missing.length > 0 && missing.length === logs.length) {
      return { ok: false, missing };
    }
    // A name two of a package's modules give through `export *`: never
    // guessed, refused naming the package and the name.
    const ambiguous = logs.flatMap((log): string[] => {
      const id = textOf(log, "id");
      const name = / re-exports "(?<name>[^"]+)"/u.exec(
        plain(textOf(log, "message"))
      )?.groups?.name;
      return field(log, "code") === "AMBIGUOUS_EXTERNAL_NAMESPACES" &&
        id.startsWith(entryPrefix) &&
        name !== undefined
        ? [
            `"${entryPackage(id.slice(entryPrefix.length))}" doesn't export "${name}": two of its modules give one by that name.`,
          ]
        : [];
    });
    const [first] = logs;
    // An entry built alone, whose file Rolldown failed on: a JSON file
    // imports nothing, so its error is its own.
    const [only, ...others] = taken.keys();
    const alone =
      only === undefined || others.length > 0
        ? undefined
        : fileRefusal(only, fileOf.get(only) ?? "", field(first, "code"));
    const why =
      refusals[0] ??
      ambiguous[0] ??
      alone ??
      plain(first instanceof Error ? first.message : textOf(first, "message"))
        .split("\n")[0]
        ?.replace(/^\[[A-Z_]+\] /u, "") ??
      "The packages can't be built.";
    return { ok: false, refusal: why.slice(0, 500) };
  }
};

/** The answer for the built `todo`, from the files the bundle made. */
const answered = (
  todo: readonly string[],
  files: ReadonlyMap<string, string>,
  commonJs: string[],
  refused: Record<string, string[]>
): PackageBuildAnswer => {
  const modules: Record<string, string> = {};
  const chunks: Record<string, string> = {};
  const byFile = new Map(todo.map((entry) => [packageFileName(entry), entry]));
  for (const [file, text] of files) {
    const entry = byFile.get(file);
    if (entry !== undefined) {
      modules[entry] = text;
    } else if (file.startsWith(packageChunkPrefix)) {
      chunks[file] = text;
    }
  }
  return { ok: true, modules, chunks, refused, commonJs };
};

/** What `answer`'s modules and chunks come to, as the answer carries them. */
const answerSize = (answer: PackageBuildAnswer): number =>
  [...Object.values(answer.modules), ...Object.values(answer.chunks)].reduce(
    (sum, text) => sum + asciiJson(text).length,
    0
  );

/** The packages of the three largest entries of `sizes`, largest first. */
export const largestOf = (sizes: ReadonlyMap<string, number>): string[] =>
  [
    ...new Set(
      [...sizes]
        .toSorted(([, a], [, b]) => b - a)
        .map(([entry]) => entryPackage(entry))
    ),
  ].slice(0, 3);

/**
 * `entries` built for `target` from the App's packages at `appDir`, each
 * with the names taken of it: each entry's module, the chunks they share,
 * why each one that can't build doesn't, and which stand in for a
 * CommonJS module.
 */
export const bundled = async (
  appDir: string,
  target: BuildTarget,
  entries: readonly (readonly [string, readonly string[]])[],
  limits: BuilderLimits
): Promise<PackageBuildAnswer> => {
  const refused: Record<string, string[]> = {};
  const namesOf = new Map(
    entries.map(([entry, names]) => [entry, new Set(names)])
  );
  let todo = entries.map(([entry]) => entry);
  while (todo.length > 0) {
    const taken = todo.map((entry): [string, string[]] => [
      entry,
      [...(namesOf.get(entry) ?? [])],
    ]);
    // oxlint-disable-next-line no-await-in-loop -- built again only after the last build says why
    const ran = await bundleOnce(appDir, target, taken, limits);
    if (ran.ok) {
      return answered(todo, ran.files, ran.commonJs, refused);
    }
    if ("missing" in ran) {
      for (const [entry, name] of ran.missing) {
        namesOf.get(entry)?.delete(name);
      }
      continue;
    }
    const failing = new Map<string, string[]>();
    // What each entry built alone comes to: the largest named where they
    // are too large together.
    const sizes = new Map<string, number>();
    if (todo.length > 1) {
      for (const [entry, names] of taken) {
        // oxlint-disable-next-line no-await-in-loop -- one entry at a time
        const alone = await bundled(appDir, target, [[entry, names]], limits);
        const reasons = alone.ok ? alone.refused[entry] : undefined;
        if (reasons !== undefined) {
          failing.set(entry, reasons);
        } else if (alone.ok) {
          sizes.set(entry, answerSize(alone));
        }
      }
    }
    // Each builds alone and not all together: refused together. A module
    // past its size (`tooLarge`) refuses the entry it is alone, named, the
    // others building; past it together, each, naming the largest.
    const together =
      todo.length === 1
        ? undefined
        : tooLargeTogetherSentence(largestOf(sizes));
    for (const entry of failing.size === 0 ? todo : failing.keys()) {
      refused[entry] = failing.get(entry) ?? [
        "refusal" in ran
          ? ran.refusal
          : (together ?? tooLargeSentence(entryPackage(entry))),
      ];
    }
    todo =
      failing.size === 0 ? [] : todo.filter((entry) => !failing.has(entry));
  }
  return { ok: true, modules: {}, chunks: {}, refused, commonJs: [] };
};
