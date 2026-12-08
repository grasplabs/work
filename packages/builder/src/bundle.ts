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
 * Each file Rolldown makes is then named by its address (shared's
 * module-addresses.ts), importing the others by theirs, so the same file
 * is the same name for every App; a page's imports of the kit's React by
 * its flat name (`kitModuleName`), which the page's import map resolves.
 *
 * An entry that turns out not to export a name the App takes is built
 * again without it, for the App's own check to refuse the import. A build
 * that fails is told apart entry by entry, each alone, so only the
 * entries that can't build are refused and the rest build together.
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

import { addressModules } from "@grasp-os/shared/module-addresses";
import {
  entryLoads,
  entryPackage,
  kitModuleName,
  kitPeers,
  packageBuildFiles,
  packageFileName,
  packageManifestBytes,
  tooLargeSentence,
  tooLargeTogetherSentence,
  wholeEntry,
} from "@grasp-os/shared/packages";
import type { PackageFile, PackageManifest } from "@grasp-os/shared/packages";
import { rolldown } from "rolldown";
import type { OutputChunk, Plugin } from "rolldown";
import { esmExternalRequirePlugin } from "rolldown/plugins";
import { parseSync } from "rolldown/utils";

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
 * Whether module `file`, in the lock laid out at `lockDir` (its real
 * path), is CommonJS, as Rolldown tells (its `ModuleInfo.inputFormat`):
 * by its extension, then the nearest package.json's `type` within the
 * lock's folder (never one of the machine's above it), then whether it
 * has `import` or `export` statements. A JSON or text file is an ES
 * module Rolldown makes of it.
 */
const isCommonJs = (file: string, lockDir: string): boolean => {
  if (/\.(?:cjs|cts)$/u.test(file)) {
    return true;
  }
  if (/\.(?:mjs|mts|json|txt)$/u.test(file)) {
    return false;
  }
  for (
    let dir = path.dirname(file);
    dir.startsWith(lockDir + path.sep);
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

/**
 * `text` without where the builder works: the folder its packages sit in
 * (`dir`), as itself, as its real path or from where the builder runs,
 * gone wherever it is named, a path into it or the folder alone (`.`);
 * then each path into the App's packages from the package it is in on
 * (`subject/index.js`).
 */
const withoutWorkDir = (text: string, dir: string): string => {
  const forms = [realpathSync(dir), dir, path.relative(process.cwd(), dir)];
  let said = text;
  // First, whole: a folder whose name has a space or a quote in it is
  // still one path. The folder alone after its paths, which start with it,
  // and never a bare word (`tree`) where the builder runs in its parent.
  for (const at of forms) {
    if (at.length > 0) {
      said = said.replaceAll(`${at}${path.sep}`, "");
    }
  }
  for (const at of forms) {
    if (at.includes(path.sep)) {
      said = said.replaceAll(at, ".");
    }
  }
  // Each path from after its last `node_modules/`, read in one pass: the
  // line may be as long as what it names.
  return said
    .split(/(?<cut>[\s"'`])/u)
    .map((part) => {
      const at = part.lastIndexOf("node_modules/");
      return at === -1 ? part : part.slice(at + "node_modules/".length);
    })
    .join("");
};

/** A file of a build, at its address: its manifest line and its bytes. */
interface BuiltFile {
  file: PackageFile;
  bytes: Uint8Array;
}

/** A build's files, in the order a manifest lists them, and each entry's. */
interface Built {
  files: BuiltFile[];
  entries: PackageManifest["entries"];
  /**
   * What each entry takes alone, its bytes and files, where its files
   * aren't its own (a server build's one file): as the build split by
   * what each entry imports has it (`entryReach`).
   */
  reach?: Map<string, { bytes: number; files: number }>;
}

/** The kit's modules by the flat name a page's file imports them by. */
const kitNames = new Set(kitPeers.map(kitModuleName));

const encoder = new TextEncoder();

/**
 * Rolldown's `chunks` at their addresses: each one's bytes, what it
 * imports of the others and of the kit, and each of `entries`' file and
 * exports, CommonJS where `commonJs` says.
 */
const addressed = async (
  chunks: readonly OutputChunk[],
  entries: readonly string[],
  commonJs: ReadonlySet<string>
): Promise<Built> => {
  // Each by the specifier the others import it by.
  const { modules, addresses } = await addressModules(
    Object.fromEntries(
      chunks.map((chunk) => [`./${chunk.fileName}`, chunk.code])
    )
  );
  const addressOf = (fileName: string): string | undefined =>
    addresses[`./${fileName}`];
  const files = chunks.map((chunk): BuiltFile => {
    const bytes = encoder.encode(modules[`./${chunk.fileName}`] ?? "");
    const imported = [...chunk.imports, ...chunk.dynamicImports];
    return {
      file: {
        address: addressOf(chunk.fileName) ?? "",
        sha256: createHash("sha256").update(bytes).digest("hex"),
        size: bytes.byteLength,
        imports: [
          ...new Set(
            imported.flatMap((name) => {
              const address = addressOf(name);
              return address === undefined ? [] : [address];
            })
          ),
        ].toSorted(),
        kit: [
          ...new Set(imported.filter((name) => kitNames.has(name))),
        ].toSorted(),
      },
      bytes,
    };
  });
  const byFile = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  return {
    files: files.toSorted(({ file: a }, { file: b }) =>
      a.address < b.address ? -1 : 1
    ),
    entries: Object.fromEntries(
      entries.flatMap((entry) => {
        const chunk = byFile.get(packageFileName(entry));
        const file =
          chunk === undefined ? undefined : addressOf(chunk.fileName);
        return chunk === undefined || file === undefined
          ? []
          : [
              [
                entry,
                { file, exports: chunk.exports, commonJs: commonJs.has(entry) },
              ],
            ];
      })
    ),
  };
};

/**
 * The bytes and the count of each entry's file of `built` and every file
 * it imports, statically or as it runs: what that entry alone takes.
 */
const entryReach = (
  built: Built
): Map<string, { bytes: number; files: number }> => {
  const byAddress = new Map(
    built.files.map(({ file }) => [file.address, file])
  );
  const reach = new Map<string, { bytes: number; files: number }>();
  for (const [entry, { file }] of Object.entries(built.entries)) {
    const seen = new Set<string>();
    const todo = [file];
    let sum = 0;
    for (
      let address = todo.pop();
      address !== undefined;
      address = todo.pop()
    ) {
      const found = byAddress.get(address);
      if (found !== undefined && !seen.has(address)) {
        seen.add(address);
        sum += found.size;
        todo.push(...found.imports);
      }
    }
    reach.set(entry, { bytes: sum, files: seen.size });
  }
  return reach;
};

/** What one bundle came to. */
type Bundled =
  | ({ ok: true } & Built)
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
  // As Rolldown names modules: by their real paths.
  const lockDir = realpathSync(path.dirname(appDir));
  /** The package file each entry resolves to. */
  const fileOf = new Map<string, string>();
  const importer = path.join(appDir, "app.js");
  const entryPlugin: Plugin = {
    name: "grasp-entries",
    resolveId: {
      order: "pre",
      async handler(source, from) {
        // Only Rolldown's own entries, each one this build takes: any
        // other, a package's import above all, is the grasp plugin's to
        // refuse.
        const entry = source.slice(entryPrefix.length);
        if (
          !source.startsWith(entryPrefix) ||
          from !== undefined ||
          !taken.has(entry)
        ) {
          return null;
        }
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
          !resolved.id.startsWith("\0") && isCommonJs(resolved.id, lockDir);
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
    const bundle = await rolldown({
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
    });
    const outputOptions = {
      format: "esm",
      entryFileNames: "[name].js",
      chunkFileNames: "~[hash].js",
      hashCharacters: "base36",
      minify: true,
      // The kit's React by the flat name a page imports it by.
      paths: Object.fromEntries(
        kitPeers.map((peer) => [peer, kitModuleName(peer)])
      ),
    } as const;
    let built: Built;
    try {
      // Kept in memory, then addressed.
      const { output } = await bundle.generate(outputOptions);
      built = await addressed(
        output.filter((chunk) => chunk.type === "chunk"),
        entries.map(([entry]) => entry),
        commonJs
      );
      if (target === "worker") {
        // A server build is one file of every package module, each entry's
        // own file only re-exporting from it, a dynamic import inlined: an
        // isolate takes server code only as text, read whole as it starts,
        // so one read is all a start waits on, never one read per file. What
        // each entry takes alone is the split build's (`reach`), so the one
        // past what a server takes is still named. A page's files are
        // fetched as they're needed, so its build stays split.
        const reach = entryReach(built);
        const { output: one } = await bundle.generate({
          ...outputOptions,
          codeSplitting: { groups: [{ name: "server", test: /.*/u }] },
        });
        built = {
          ...(await addressed(
            one.filter((chunk) => chunk.type === "chunk"),
            entries.map(([entry]) => entry),
            commonJs
          )),
          reach,
        };
      }
    } finally {
      await bundle.close();
    }
    // A page's file past what one may be: its entry refused (`bundled`).
    if (
      target === "browser" &&
      built.files.some(({ file }) => file.size > limits.fileBytes)
    ) {
      return { ok: false, tooLarge: true };
    }
    return { ok: true, ...built };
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
    // Rolldown's own words otherwise: their first line, without where
    // the builder works.
    const said = withoutWorkDir(
      plain(first instanceof Error ? first.message : textOf(first, "message"))
        .split("\n")[0]
        ?.replace(/^\[[A-Z_]+\] /u, "") ?? "",
      path.dirname(appDir)
    );
    const why =
      refusals[0] ??
      ambiguous[0] ??
      alone ??
      (said === "" ? "The packages can't be built." : said);
    return { ok: false, refusal: why.slice(0, 500) };
  }
};

/** What `entries` built come to: a build's manifest, its files' bytes by address, and whether they are too large together. */
export interface BuildOutcome {
  manifest: PackageManifest;
  files: Map<string, Uint8Array>;
  tooLarge: boolean;
}

/**
 * `entries` built for `target`, each with the names taken of it, until
 * each that builds does: its files and entries, and why each one that
 * can't build doesn't.
 */
const builtEach = async (
  appDir: string,
  target: BuildTarget,
  entries: readonly (readonly [string, readonly string[]])[],
  limits: BuilderLimits
): Promise<Built & { refused: Record<string, string[]> }> => {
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
      return {
        files: ran.files,
        entries: ran.entries,
        ...(ran.reach === undefined ? {} : { reach: ran.reach }),
        refused,
      };
    }
    if ("missing" in ran) {
      for (const [entry, name] of ran.missing) {
        namesOf.get(entry)?.delete(name);
      }
      continue;
    }
    const failing = new Map<string, string[]>();
    if (todo.length > 1) {
      for (const [entry, names] of taken) {
        // oxlint-disable-next-line no-await-in-loop -- one entry at a time
        const alone = await builtEach(appDir, target, [[entry, names]], limits);
        const reasons = alone.refused[entry];
        if (reasons !== undefined) {
          failing.set(entry, reasons);
        }
      }
    }
    // Each builds alone and not all together: refused together. A file
    // past its size (`tooLarge`) refuses the entry it is of alone, named,
    // the others building.
    for (const entry of failing.size === 0 ? todo : failing.keys()) {
      refused[entry] = failing.get(entry) ?? [
        "refusal" in ran ? ran.refusal : tooLargeSentence(entryPackage(entry)),
      ];
    }
    todo =
      failing.size === 0 ? [] : todo.filter((entry) => !failing.has(entry));
  }
  return { files: [], entries: {}, refused };
};

/**
 * `entries` built for `target` from the App's packages at `appDir`, each
 * with the names taken of it: its manifest (each file at its address,
 * each entry's file and exports, why each one that can't build doesn't)
 * and its files. A build whose files together are past what its target
 * takes (`serverBytes`, `pageBytes`), more files than one build may make
 * (`packageBuildFiles`) or a manifest past what core reads of one
 * (`packageManifestBytes`) refuses each entry it built, for good: one
 * whose files alone are past the bytes or the count named as the cause
 * (`tooLargeSentence`), the others as too large together
 * (`tooLargeTogetherSentence`).
 */
export const bundled = async (
  appDir: string,
  target: BuildTarget,
  entries: readonly (readonly [string, readonly string[]])[],
  limits: BuilderLimits
): Promise<BuildOutcome> => {
  const built = await builtEach(appDir, target, entries, limits);
  const total = built.files.reduce((sum, { file }) => sum + file.size, 0);
  const most = target === "worker" ? limits.serverBytes : limits.pageBytes;
  const manifest = {
    files: built.files.map(({ file }) => file),
    entries: built.entries,
    refused: built.refused,
  };
  if (
    total > most ||
    manifest.files.length > packageBuildFiles ||
    Buffer.byteLength(JSON.stringify(manifest)) > packageManifestBytes
  ) {
    const alone = built.reach ?? entryReach(built);
    const pastAlone = (entry: string): boolean => {
      const reach = alone.get(entry);
      return (
        reach !== undefined &&
        (reach.bytes > most || reach.files > packageBuildFiles)
      );
    };
    return {
      manifest: {
        files: [],
        entries: {},
        refused: {
          ...built.refused,
          ...Object.fromEntries(
            Object.keys(built.entries).map((entry) => [
              entry,
              [
                pastAlone(entry)
                  ? tooLargeSentence(entryPackage(entry))
                  : tooLargeTogetherSentence(
                      target === "worker" ? "server" : "page"
                    ),
              ],
            ])
          ),
        },
      },
      files: new Map(),
      tooLarge: true,
    };
  }
  return {
    manifest,
    files: new Map(built.files.map(({ file, bytes }) => [file.address, bytes])),
    tooLarge: false,
  };
};
