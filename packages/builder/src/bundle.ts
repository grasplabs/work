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
 * Each module Rolldown makes is then named by its address (shared's
 * module-addresses.ts), importing the others by theirs, so the same file
 * is the same name for every App; a page's imports of the kit's React by
 * its flat name (`kitModuleName`), which the page's import map resolves.
 * A page's stylesheets, and the files they and its modules point at, are
 * named by the SHA-256 of their bytes (assets.ts), each at the address
 * of that and its type (`packageAssetAddress`); each stylesheet's line
 * of the manifest names the classes it declares, which a page may then
 * write (`withClasses`).
 *
 * An entry that turns out not to export a name the App takes is built
 * again without it, for the App's own check to refuse the import. A build
 * that fails is told apart entry by entry, each alone, so only the
 * entries that can't build are refused and the rest build together.
 *
 * An ES module entry the App takes names of is built whole where it is
 * no barrel of other modules (`reexportsMax`) and its build stays small
 * (`wholeEntryBytes`), with every name it exports (`whole`), so core
 * answers the App's next edit that takes another name of it from this
 * build, asking the builder nothing (core's build.ts `covers`). Every
 * entry stays in this one build, sharing one copy of each package, so
 * no package is ever two: never one build per package. One that fails
 * built whole, gives fewer names than were taken, or makes the build too
 * large is built down to its names, as any other: building whole never
 * refuses what would build otherwise.
 */
import { createHash } from "node:crypto";
import { realpathSync } from "node:fs";
import path from "node:path";

import { addressModules } from "@grasp-os/shared/module-addresses";
import {
  entryLoads,
  entryPackage,
  isPackageAssetType,
  kitModuleName,
  kitPeers,
  packageAssetAddress,
  packageBuildFiles,
  packageClassBytes,
  packageFileName,
  packageManifestBytes,
  tooLargeSentence,
  tooLargeTogetherSentence,
  wholeEntry,
} from "@grasp-os/shared/packages";
import type { PackageFile, PackageManifest } from "@grasp-os/shared/packages";
import { build } from "rolldown";
import type { OutputAsset, OutputChunk, Plugin } from "rolldown";
import { esmExternalRequirePlugin } from "rolldown/plugins";
import { parseSync } from "rolldown/utils";

import {
  assetFileName,
  assetsPlugin,
  assetTypeOf,
  fileRefusal as kindRefusal,
  stylesheetClasses,
  stylesheetFileName,
} from "./assets.ts";
import { graspPlugin } from "./plugin.ts";
import type { ResolvedFile } from "./plugin.ts";
import { tooLargeToBuild } from "./settings.ts";
import type { BuilderLimits, BuildTarget } from "./settings.ts";
import { isSystemError } from "./store.ts";

/** The id of the module standing in for entry `entry`. */
const entryPrefix = "\0grasp-entry:";

/**
 * The most names an entry's own file re-exports of other modules
 * (`export * from`, `export { a } from`) for it to be built whole: past
 * it, it is a barrel (an icon set's, a utility library's index), whose
 * whole is far more than what an App takes of it.
 */
const reexportsMax = 32;

/**
 * The most an entry built whole may take, its file and every file it
 * loads: past it, it is built down to the names the App takes, as a
 * page loads all of it.
 */
const wholeEntryBytes = 256 * 1024;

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
 * Whether the file an import resolved to (`found`) is CommonJS, as
 * Rolldown tells (its `ModuleInfo.inputFormat`): by its extension, then
 * the `type` of the package.json the resolver found for it, then whether
 * it has `import` or `export` statements; both read through the view the
 * import was resolved in. A JSON or text file is an ES module Rolldown
 * makes of it, and so is a stylesheet or a file a page loads (assets.ts).
 */
const isCommonJs = (found: ResolvedFile): boolean => {
  if (/\.(?:cjs|cts)$/u.test(found.file)) {
    return true;
  }
  if (
    /\.(?:mjs|mts|json|txt)$/u.test(found.file) ||
    assetTypeOf(found.file) !== undefined
  ) {
    return false;
  }
  if (field(found.manifest(), "type") === "module") {
    return false;
  }
  const text = found.text();
  return (
    text !== undefined && !parseSync(found.file, text).module.hasModuleSyntax
  );
};

/**
 * Why `entry` can't be imported for `target`, by the package file it
 * resolves to (`file`), never by the name it is imported by, so an
 * `exports` alias (`./data` for `./data.json`) is refused as the file is:
 * a kind of file the build doesn't take there (assets.ts), before the
 * build, never parsed as code; or, once Rolldown has failed on it (its
 * error's `code`), a JSON file that isn't valid JSON. One sentence each,
 * in place of Rolldown's words.
 */
const fileRefusal = (
  entry: string,
  file: string,
  target: BuildTarget,
  code?: unknown
): string | undefined =>
  kindRefusal(entry, file, target) ??
  (code === "JSON_PARSE" && file.endsWith(".json")
    ? `${entry} isn't valid JSON, so an App can't import it.`
    : undefined);

/**
 * Whether `found`'s own file re-exports more names of other modules than
 * `reexportsMax`. A JSON or text file re-exports none, never parsed as
 * code.
 */
const isBarrel = (found: ResolvedFile): boolean => {
  if (/\.(?:json|txt)$/u.test(found.file)) {
    return false;
  }
  const text = found.text();
  return (
    text === undefined ||
    parseSync(found.file, text)
      .module.staticExports.flatMap(({ entries }) => entries)
      .filter(({ moduleRequest }) => moduleRequest !== null).length >
      reexportsMax
  );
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
}

/** The kit's modules by the flat name a page's file imports them by. */
const kitNames = new Set(kitPeers.map(kitModuleName));

const encoder = new TextEncoder();

const sha256Of = (bytes: Uint8Array): string =>
  createHash("sha256").update(bytes).digest("hex");

/** The addresses of those of `named` (files of a build no module is, by their names) that `text` names. */
const pointedAt = (
  text: string,
  named: ReadonlyMap<string, string>
): string[] =>
  [...named].flatMap(([name, address]) =>
    text.includes(name) ? [address] : []
  );

/** A file no module is, `type` by its name's extension: its bytes, and the emitted files it points at, at its address (`packageAssetAddress`). */
const assetFile = async (
  fileName: string,
  bytes: Uint8Array,
  imports: readonly string[]
): Promise<BuiltFile> => {
  const type = fileName.slice(fileName.indexOf(".") + 1);
  if (!isPackageAssetType(type)) {
    throw new TypeError(`${fileName} is of no type a page loads.`);
  }
  const sha256 = sha256Of(bytes);
  return {
    file: {
      address: await packageAssetAddress(sha256, type),
      sha256,
      size: bytes.byteLength,
      type,
      imports: [...new Set(imports)].toSorted(),
      kit: [],
    },
    bytes,
  };
};

const decoder = new TextDecoder();

/**
 * `files`, in the order a manifest lists them, each stylesheet with the
 * classes it declares (`stylesheetClasses`), named stylesheet by
 * stylesheet until they take `packageClassBytes` of the manifest: the
 * first name past it and every one after it left out, so what a build
 * names is the same whatever else it holds after it.
 */
const withClasses = (files: readonly BuiltFile[]): BuiltFile[] => {
  let left = packageClassBytes;
  return files.map((each) => {
    if (each.file.type !== "css") {
      return each;
    }
    const classes: string[] = [];
    // Once the budget is spent, the rest name none: not parsed at all.
    for (const name of left === 0
      ? []
      : stylesheetClasses(decoder.decode(each.bytes))) {
      // Its JSON and the comma after it.
      const bytes = Buffer.byteLength(JSON.stringify(name)) + 1;
      if (bytes > left) {
        left = 0;
        break;
      }
      left -= bytes;
      classes.push(name);
    }
    return { file: { ...each.file, classes }, bytes: each.bytes };
  });
};

/**
 * Rolldown's `chunks` at their addresses, and its `assets` and each
 * chunk's stylesheet (`stylesheetOf`, assets.ts) by the SHA-256 of their
 * bytes: each one's bytes, what it loads of the others and imports of the
 * kit, a stylesheet's classes (`withClasses`), and each of `entries`'
 * file and exports, CommonJS where `commonJs` says, built whole where
 * `whole` does.
 */
const addressed = async (
  chunks: readonly OutputChunk[],
  assets: readonly OutputAsset[],
  stylesheetOf: (chunk: string) => string | undefined,
  entries: readonly string[],
  {
    commonJs,
    whole,
  }: { commonJs: ReadonlySet<string>; whole: ReadonlySet<string> }
): Promise<Built> => {
  // Each by the specifier the others import it by.
  const { modules, addresses } = await addressModules(
    Object.fromEntries(
      chunks.map((chunk) => [`./${chunk.fileName}`, chunk.code])
    )
  );
  const addressOf = (fileName: string): string | undefined =>
    addresses[`./${fileName}`];
  const emitted = await Promise.all(
    assets.map(
      async (asset) =>
        await assetFile(
          asset.fileName,
          typeof asset.source === "string"
            ? encoder.encode(asset.source)
            : asset.source,
          []
        )
    )
  );
  // Each by the name what points at it names it by.
  const named = new Map(
    assets.map(({ fileName }, at) => [
      fileName,
      emitted[at]?.file.address ?? "",
    ])
  );
  const stylesheets = new Map(
    await Promise.all(
      chunks.flatMap((chunk) => {
        const code = stylesheetOf(chunk.fileName);
        return code === undefined
          ? []
          : [
              (async () =>
                [
                  chunk.fileName,
                  await assetFile(
                    stylesheetFileName(code),
                    encoder.encode(code),
                    pointedAt(code, named)
                  ),
                ] as const)(),
            ];
      })
    )
  );
  const files = chunks.map((chunk): BuiltFile => {
    const bytes = encoder.encode(modules[`./${chunk.fileName}`] ?? "");
    const imported = [...chunk.imports, ...chunk.dynamicImports];
    const stylesheet = stylesheets.get(chunk.fileName)?.file.address;
    return {
      file: {
        address: addressOf(chunk.fileName) ?? "",
        sha256: sha256Of(bytes),
        size: bytes.byteLength,
        type: "js",
        imports: [
          ...new Set([
            ...imported.flatMap((name) => {
              const address = addressOf(name);
              return address === undefined ? [] : [address];
            }),
            ...(stylesheet === undefined ? [] : [stylesheet]),
            ...pointedAt(chunk.code, named),
          ]),
        ].toSorted(),
        kit: [
          ...new Set(imported.filter((name) => kitNames.has(name))),
        ].toSorted(),
      },
      bytes,
    };
  });
  const byFile = new Map(chunks.map((chunk) => [chunk.fileName, chunk]));
  // One file of each address: a stylesheet two chunks share is one.
  const all = new Map(
    [...files, ...stylesheets.values(), ...emitted].map((each) => [
      each.file.address,
      each,
    ])
  );
  return {
    files: withClasses(
      [...all.values()].toSorted(({ file: a }, { file: b }) =>
        a.address < b.address ? -1 : 1
      )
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
                {
                  file,
                  exports: chunk.exports,
                  commonJs: commonJs.has(entry),
                  whole: whole.has(entry),
                },
              ],
            ];
      })
    ),
  };
};

/** What one bundle came to. */
type Bundled =
  | ({ ok: true } & Built)
  | { ok: false; tooLarge: true }
  | { ok: false; missing: [string, string][] }
  | { ok: false; refusal: string };

/**
 * One Rolldown build of `entries`, each taking its names, from the App's
 * packages at `appDir`: each of `promoted` built whole where it is an ES
 * module and no barrel (`isBarrel`).
 */
const bundleOnce = async (
  appDir: string,
  target: BuildTarget,
  entries: [string, string[]][],
  limits: BuilderLimits,
  promoted: ReadonlySet<string>
): Promise<Bundled> => {
  const refusals: string[] = [];
  const commonJs = new Set<string>();
  const whole = new Set<string>();
  const taken = new Map(entries);
  const grasp = graspPlugin(path.dirname(appDir), target, refusals);
  const assets = assetsPlugin(grasp, target, refusals, (file) =>
    withoutWorkDir(file, path.dirname(appDir))
  );
  /** The package file each entry resolves to, on the disk. */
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
        const found = grasp.resolvedFile(resolved.id);
        if (found !== undefined) {
          fileOf.set(entry, found.file);
        }
        const refusal = fileRefusal(entry, fileOf.get(entry) ?? "", target);
        if (refusal !== undefined) {
          refusals.push(refusal);
          return this.error(refusal);
        }
        const commonJsEntry = found !== undefined && isCommonJs(found);
        if (commonJsEntry) {
          commonJs.add(entry);
        }
        // Taken whole, an ES module is its own entry: its namespace is the
        // entry's. So is one built whole of the App's own accord, never a
        // stylesheet or a file a page loads, which no module is.
        if (
          !commonJsEntry &&
          ((taken.get(entry) ?? []).includes(wholeEntry) ||
            (promoted.has(entry) &&
              found !== undefined &&
              assetTypeOf(found.file) === undefined &&
              !isBarrel(found)))
        ) {
          whole.add(entry);
          return resolved;
        }
        return { id: source, moduleSideEffects: true };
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
      transform: { define: { "process.env.NODE_ENV": '"production"' } },
      plugins: [
        entryPlugin,
        // Before the grasp plugin's `load`: a stylesheet or a file a page
        // loads is its, read as bytes, never as a module's text.
        assets.plugin,
        grasp.plugin,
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
        assetFileNames: assetFileName,
        hashCharacters: "base36",
        minify: true,
        // The kit's React by the flat name a page imports it by.
        paths: Object.fromEntries(
          kitPeers.map((peer) => [peer, kitModuleName(peer)])
        ),
      },
      // Kept in memory, then addressed.
      write: false,
    });
    const built = await addressed(
      output.filter((chunk) => chunk.type === "chunk"),
      output.filter((asset) => asset.type === "asset"),
      assets.stylesheetOf,
      entries.map(([entry]) => entry),
      { commonJs, whole }
    );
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
        : fileRefusal(
            only,
            fileOf.get(only) ?? "",
            target,
            field(first, "code")
          );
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

/**
 * What `entries` built come to: a build's manifest, its files' bytes by
 * address, whether they are too large together, and how many Rolldown
 * builds it took (`bundles`), for the log.
 */
export interface BuildOutcome {
  manifest: PackageManifest;
  files: Map<string, Uint8Array>;
  tooLarge: boolean;
  bundles: number;
}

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

/** Whether `built`'s files, its manifest's line with `refused`, are past what a build for `target` may come to. */
const pastLimits = (
  built: Built,
  refused: Record<string, string[]>,
  target: BuildTarget,
  limits: BuilderLimits
): boolean => {
  const files = built.files.map(({ file }) => file);
  return (
    files.reduce((sum, { size }) => sum + size, 0) >
      (target === "worker" ? limits.serverBytes : limits.pageBytes) ||
    files.length > packageBuildFiles ||
    Buffer.byteLength(
      JSON.stringify({ files, entries: built.entries, refused })
    ) > packageManifestBytes
  );
};

/**
 * Of `built`, the entries of `promoted` built whole (`whole`) that may
 * not stay so: past `wholeEntryBytes` with every file they load, or not
 * exporting a name taken of them (`namesOf`), which a build of their
 * names alone may give (a CommonJS module's, through an `export *`).
 */
const wholeTooMuch = (
  built: Built,
  promoted: ReadonlySet<string>,
  namesOf: ReadonlyMap<string, ReadonlySet<string>>
): Set<string> => {
  const reach = entryReach(built);
  return new Set(
    [...promoted].filter((entry) => {
      const each = Object.hasOwn(built.entries, entry)
        ? built.entries[entry]
        : undefined;
      return (
        each?.whole === true &&
        ((reach.get(entry)?.bytes ?? 0) > wholeEntryBytes ||
          [...(namesOf.get(entry) ?? [])].some(
            (name) => name !== entryLoads && !each.exports.includes(name)
          ))
      );
    })
  );
};

/**
 * What of `promoted` to try whole in the build after `built`, a build
 * with `promoted` that built (`refused` its entries refused so far):
 * none to change (undefined) where it stands; else those of them not
 * whole too much (`wholeTooMuch`), or none at all where it is past its
 * limits (`pastLimits`) or they were cut down once before (`demoted`).
 */
const promotedAfter = (
  built: Built,
  promoted: ReadonlySet<string>,
  namesOf: ReadonlyMap<string, ReadonlySet<string>>,
  demoted: boolean,
  past: () => boolean
): Set<string> | undefined => {
  if (promoted.size === 0) {
    return undefined;
  }
  const tooMuch = wholeTooMuch(built, promoted, namesOf);
  if (tooMuch.size === 0) {
    return past() ? new Set() : undefined;
  }
  return demoted
    ? new Set()
    : new Set([...promoted].filter((entry) => !tooMuch.has(entry)));
};

/**
 * `entries` built for `target`, each with the names taken of it, until
 * each that builds does: its files and entries, why each one that can't
 * build doesn't, and how many Rolldown builds that took. Each of
 * `promoted` is tried whole first
 * (`bundleOnce`): one whole too much (`wholeTooMuch`) is built down to its
 * names in the next build, and every one is once a build with any whole
 * fails, is past its limits (`pastLimits`), or has one too much again.
 */
const builtEach = async (
  appDir: string,
  target: BuildTarget,
  entries: readonly (readonly [string, readonly string[]])[],
  limits: BuilderLimits,
  promotedFirst: ReadonlySet<string> = new Set()
): Promise<Built & { refused: Record<string, string[]>; bundles: number }> => {
  const refused: Record<string, string[]> = {};
  let bundles = 0;
  const namesOf = new Map(
    entries.map(([entry, names]) => [entry, new Set(names)])
  );
  let todo = entries.map(([entry]) => entry);
  let promoted = promotedFirst;
  let demoted = false;
  while (todo.length > 0) {
    const taken = todo.map((entry): [string, string[]] => [
      entry,
      [...(namesOf.get(entry) ?? [])],
    ]);
    // oxlint-disable-next-line no-await-in-loop -- built again only after the last build says why
    const ran = await bundleOnce(appDir, target, taken, limits, promoted);
    bundles += 1;
    if (ran.ok) {
      const next = promotedAfter(ran, promoted, namesOf, demoted, () =>
        pastLimits(ran, refused, target, limits)
      );
      if (next === undefined) {
        return { files: ran.files, entries: ran.entries, refused, bundles };
      }
      promoted = next;
      demoted = true;
      continue;
    }
    if ("missing" in ran) {
      for (const [entry, name] of ran.missing) {
        namesOf.get(entry)?.delete(name);
      }
      continue;
    }
    // Refused with entries built whole: built down to their names before
    // any is told apart, so building whole never refuses what builds
    // otherwise (a file past what a page's may be, one Rolldown fails on).
    if (promoted.size > 0) {
      promoted = new Set();
      continue;
    }
    const failing = new Map<string, string[]>();
    if (todo.length > 1) {
      for (const [entry, names] of taken) {
        // oxlint-disable-next-line no-await-in-loop -- one entry at a time
        const alone = await builtEach(appDir, target, [[entry, names]], limits);
        bundles += alone.bundles;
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
  return { files: [], entries: {}, refused, bundles };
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
  const built = await builtEach(
    appDir,
    target,
    entries,
    limits,
    // Each the App takes names of: one it takes whole already is.
    new Set(
      entries.flatMap(([entry, names]) =>
        names.includes(wholeEntry) ? [] : [entry]
      )
    )
  );
  const most = target === "worker" ? limits.serverBytes : limits.pageBytes;
  const manifest = {
    files: built.files.map(({ file }) => file),
    entries: built.entries,
    refused: built.refused,
  };
  if (pastLimits(built, built.refused, target, limits)) {
    const alone = entryReach(built);
    const pastAlone = (entry: string): boolean => {
      const reach = alone.get(entry);
      return (
        reach !== undefined &&
        (reach.bytes > most || reach.files > packageBuildFiles)
      );
    };
    const refused = {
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
    };
    // Each reason as said where they fit what core reads of a manifest;
    // else one sentence for each entry, which `packageBuildEntries` of
    // them always fit.
    const fits =
      Buffer.byteLength(JSON.stringify({ files: [], entries: {}, refused })) <=
      packageManifestBytes;
    return {
      manifest: {
        files: [],
        entries: {},
        refused: fits
          ? refused
          : Object.fromEntries(
              Object.keys(refused).map((entry) => [entry, [tooLargeToBuild]])
            ),
      },
      files: new Map(),
      tooLarge: true,
      bundles: built.bundles,
    };
  }
  return {
    manifest,
    files: new Map(built.files.map(({ file, bytes }) => [file.address, bytes])),
    tooLarge: false,
    bundles: built.bundles,
  };
};
