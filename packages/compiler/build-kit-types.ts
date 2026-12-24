// The kit's types, as App code is checked against them: the declarations of
// its own packages and what those reach of others', in chunks.

import { readFileSync, statSync, readdirSync } from "node:fs";
import nativePath from "node:path";
import { fileURLToPath } from "node:url";

import {
  runTsc,
  makeRequest,
  EXIT_CRASHED,
  parseReply,
  NotFoundError,
  memoryFileSystem,
} from "@tsrs/wasm/core";
import type {
  HostFileSystem,
  Diagnostic as TscDiagnostic,
  FileStat,
} from "@tsrs/wasm/core";
import { rolldown } from "rolldown";
import type { Plugin as RolldownPlugin } from "rolldown";
import { dts } from "rolldown-plugin-dts";
import { ResolverFactory } from "rolldown/experimental";
import { parseSync } from "vite-plus";

import {
  runtimeFileOf,
  path,
  realPath,
  ownPackages,
  root,
  sourcesIn,
  ownSourceOf,
  ownModuleOf,
  kitSourceOf,
  exportTarget,
  manifestSchema,
} from "./build-sources.ts";
import { NodeModule } from "./pinned-wasm.ts";
import { compilerOptions, serverLibs } from "./src/type-check.ts";
import { tsrsWasm, tsrsWasmNotice } from "./tsrs-wasm/wasm.ts";

/**
 * Drops JSDoc comments: most of lucide-react's declarations, and nothing
 * a type check reads. oxc's parser (Vite+'s) finds them.
 */
const withoutDocComments = (source: string): string => {
  let result = "";
  let kept = 0;
  for (const { type, start, end } of parseSync("types.d.ts", source).comments) {
    if (type === "Block" && source.startsWith("/**", start)) {
      result += source.slice(kept, start);
      kept = end;
    }
  }
  return result + source.slice(kept);
};

const declaration = /\.d\.[cm]?ts$/u;

/** A module that imports each of `specifiers`, which a program starts from. */
const importing = (specifiers: readonly string[]): string =>
  specifiers.map((specifier) => `import "${specifier}";`).join("\n");

/**
 * `importing`, for a program of the sources on disk: a kit module no
 * package exports (`runtimeFiles`) by its file.
 */
const importingSources = (specifiers: readonly string[]): string =>
  importing(
    specifiers.map((specifier) => runtimeFileOf(specifier) ?? specifier)
  );

/**
 * How the kit is loaded at build time: the options App code is checked
 * with, and the worker lib too, what an App's server code is checked
 * against (type-check.ts `serverTarget`), which no page is. Third-party
 * declarations can have errors that don't matter here.
 */
const { paths: _appPaths, ...checkOptions } = compilerOptions;
const kitOptions = {
  ...checkOptions,
  skipLibCheck: true,
  lib: [...compilerOptions.lib, ...serverLibs],
};

/**
 * tsrs, the checker App code is checked with (type-check.ts): its
 * WebAssembly as pinned (tsrs-wasm/: tsrs's own build with a smaller
 * stack and small patches), which a release ships.
 */
export const tsrsBytes = await tsrsWasm();
/**
 * The same tsrs as its package ships it, compiled once, which every
 * build-time check and emit of the kit runs on: they read the kit's
 * sources whole, here in Node, and need more memory than the pinned
 * module lets one check of an App take (tsrs-wasm/patches/max-memory.patch).
 * Both check alike (tsrs-wasm/wasm.test.ts).
 */
const tsrsModule = new NodeModule(
  readFileSync(fileURLToPath(import.meta.resolve("@tsrs/wasm/tsrs.wasm")))
);
/** What a release ships beside it: what it changes, tsrs's NOTICE and LICENSE. */
export const tsrsNotice = tsrsWasmNotice();

/** The errors of tsrs's `tsc -p <config>` over `host`. */
const tsrs = (host: HostFileSystem, config: string): TscDiagnostic[] => {
  const stderr: string[] = [];
  const decoder = new TextDecoder();
  const { exitCode, reply } = runTsc(
    tsrsModule,
    makeRequest(["-p", config], { cwd: path.dirname(config), json: true }),
    host,
    {
      env: {},
      stderr: (chunk) => {
        stderr.push(decoder.decode(chunk, { stream: true }));
      },
    }
  );
  if (exitCode === EXIT_CRASHED) {
    throw new Error(`tsrs stopped: ${stderr.join("")}`);
  }
  return parseReply(reply).filter(({ category }) => category === 1);
};

const messageOf = ({ fileName, text }: TscDiagnostic): string =>
  `${fileName ?? ""} ${text}`.trim();

/** A failed read of `file`, as tsrs's host says a path is missing. */
export const missing = (file: string, error: unknown): never => {
  if (
    error instanceof Error &&
    "code" in error &&
    (error.code === "ENOENT" || error.code === "ENOTDIR")
  ) {
    throw new NotFoundError(file);
  }
  throw error;
};

/** A directory entry's kind, as tsrs's host names it. */
const kindOf = (entry: {
  isDirectory: () => boolean;
  isFile: () => boolean;
  isSymbolicLink?: () => boolean;
}): "f" | "d" | "l" | "o" => {
  if (entry.isDirectory()) {
    return "d";
  }
  if (entry.isFile()) {
    return "f";
  }
  return entry.isSymbolicLink?.() === true ? "l" : "o";
};

/**
 * The real file system as tsrs reads it (as its own Node host does), with
 * `overlay`'s files on top: every file it reads goes in `read`, every file
 * it writes in `written`, and nothing is written to disk.
 */
const diskHost = (
  overlay: Readonly<Record<string, string>>,
  read: Map<string, string>,
  written = new Map<string, string>()
): HostFileSystem => {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  return {
    readFile: (file) => {
      if (Object.hasOwn(overlay, file)) {
        return encoder.encode(overlay[file]);
      }
      try {
        const bytes = readFileSync(file);
        read.set(file, decoder.decode(bytes));
        return bytes;
      } catch (error) {
        return missing(file, error);
      }
    },
    stat: (file): FileStat => {
      if (Object.hasOwn(overlay, file)) {
        return { kind: "f", size: overlay[file]?.length ?? 0, mtimeNs: 0n };
      }
      try {
        const found = statSync(file, { bigint: true });
        // A stat follows links: what it finds is never one.
        const kind = kindOf({
          isDirectory: () => found.isDirectory(),
          isFile: () => found.isFile(),
        });
        return {
          kind: kind === "l" ? "o" : kind,
          size: found.size,
          mtimeNs: found.mtimeNs,
        };
      } catch (error) {
        return missing(file, error);
      }
    },
    // By name, not in the file system's order (`sourcesIn`): what tsrs
    // finds in a directory orders what the kit's types hold.
    readDir: (directory) => {
      try {
        return (
          readdirSync(directory, { withFileTypes: true })
            // A directory's names are each its own: never equal.
            .toSorted((a, b) => (a.name < b.name ? -1 : 1))
            .map((entry): ["f" | "d" | "l" | "o", string] => [
              kindOf(entry),
              entry.name,
            ])
        );
      } catch (error) {
        return missing(directory, error);
      }
    },
    realpath: (file) => {
      if (Object.hasOwn(overlay, file)) {
        return file;
      }
      try {
        return realPath(file);
      } catch (error) {
        return missing(file, error);
      }
    },
    writeFile: (file, data) => {
      written.set(file, decoder.decode(data));
    },
    remove: () => {
      throw new Error("The kit's build removes nothing.");
    },
    chtimes: () => {
      // Nothing is written to disk.
    },
  };
};

/**
 * Where a file of a package (by its real path) is in the kit's types:
 * `/node_modules/<name>/…`, the platform's own packages by their sources;
 * undefined for a file of no package (the compiler's own package.json).
 */
const kitPathOf = (real: string): string | undefined => {
  const own = Object.entries(ownPackages).find(([, dir]) =>
    real.startsWith(`${dir}/`)
  );
  if (own !== undefined) {
    const [packageName, dir] = own;
    return `/node_modules/${packageName}${real.slice(dir.length)}`;
  }
  const inPackage = real.split("/node_modules/").at(-1) ?? real;
  return inPackage === real ? undefined : `/node_modules/${inPackage}`;
};

/**
 * The files a type check of the kit's sources reads, by the path the
 * isolate knows them by (see src/type-check.ts): tsrs loads everything
 * App code may import, with the options the isolate checks with, and
 * every file it reads is kept. Packages are flattened into
 * `/node_modules/<name>`, the platform's own as their sources: what the
 * type chunks are made of (`typeChunks`). Two versions of one package would clash, and fail the
 * build. TypeScript's own libs are tsrs's, never read from disk.
 */
export const collectTypes = (specifiers: string[]): Record<string, string> => {
  const entry = path.join(root, "kit-types.ts");
  const config = path.join(root, "kit-types.tsconfig.json");
  const read = new Map<string, string>();
  const [error] = tsrs(
    diskHost(
      {
        [entry]: importingSources(specifiers),
        [config]: JSON.stringify({
          compilerOptions: kitOptions,
          files: [entry],
        }),
      },
      read
    ),
    config
  );
  if (error !== undefined) {
    throw new Error(`The kit doesn't type-check: ${messageOf(error)}`);
  }
  const types: Record<string, string> = {};
  for (const [file, content] of read) {
    const name = kitPathOf(realPath(file));
    if (name === undefined) {
      continue;
    }
    const kept = declaration.test(name) ? withoutDocComments(content) : content;
    if (types[name] !== undefined && types[name] !== kept) {
      throw new Error(`Two versions of ${name} in the kit's types`);
    }
    types[name] = kept;
  }
  return types;
};

/**
 * The type chunks: the platform's own packages as App code type-checks
 * against them, rolled up into one declaration file per module it may
 * import (`@grasp-os/sdk/app/react`, `@grasp-os/app-kit/components/button`, the
 * server and workflow modules, …) and chunks for what those
 * share, with the packages they reach inlined. A check parses only the
 * chunks the modules it imports reach, never the sources of everything
 * those name: any import of the SDK used to bring all of
 * `@grasp-os/shared` with it.
 */

/** Whether `file` is one of the platform's own packages' sources. */
const isOwnSource = (file: string): boolean =>
  Object.values(ownPackages).some((dir) => file.startsWith(`${dir}/src/`));

const typescriptSource = /\.tsx?$/u;

/** Where a source's declaration goes: `app.ts` → `app.d.ts`. */
const declarationOf = (source: string): string =>
  source.replace(typescriptSource, ".d.ts");

/**
 * The declarations of the platform's own sources that `specifiers` reach,
 * by `declarationOf` their source, as tsrs emits them with the options the
 * kit is loaded with, without checking them again: `collectTypes` did.
 * Declaration files among the sources are as they are. Every own source
 * is a root of the program: one only reached through the workspace's
 * links in node_modules would be a library's, which emits nothing.
 */
const emitOwnDeclarations = (
  specifiers: readonly string[],
  replaced: Readonly<Record<string, string>>
): Map<string, string> => {
  const entry = path.join(root, "kit-declarations.ts");
  const config = path.join(root, "kit-declarations.tsconfig.json");
  const read = new Map<string, string>();
  const written = new Map<string, string>();
  // Unchecked, so its only errors are the declarations' own: a type it
  // can't name, which would leave its file out.
  const [error] = tsrs(
    diskHost(
      {
        ...replaced,
        [entry]: importingSources(specifiers),
        [config]: JSON.stringify({
          compilerOptions: {
            ...kitOptions,
            noEmit: false,
            declaration: true,
            emitDeclarationOnly: true,
            noCheck: true,
          },
          files: [
            entry,
            ...Object.values(ownPackages).flatMap((dir) =>
              sourcesIn(path.join(dir, "src"))
            ),
          ],
        }),
      },
      read,
      written
    ),
    config
  );
  if (error !== undefined) {
    throw new Error(`The kit's declarations don't emit: ${messageOf(error)}`);
  }
  const declarations = new Map<string, string>();
  for (const [file, text] of [...read, ...written]) {
    const real = realPath(path.dirname(file));
    const source = path.join(real, path.basename(file));
    if (isOwnSource(source) && declaration.test(source)) {
      declarations.set(source, text);
    }
  }
  return declarations;
};

/**
 * Where a type chunk goes in the kit's types, under `/node_modules/`: at
 * the source of its main module (`@grasp-os/runtime/src/app/react` for the chunk
 * of `@grasp-os/runtime/react`), so a diagnostic that names a module
 * (`typeof import("/node_modules/@grasp-os/runtime/src/app/react")`) names it as
 * a check of the sources did, with no hash that changes from release to
 * release. A chunk the entries share takes `.shared.d.ts` there.
 */
const chunkPathOf = (declarationFile: string): string => {
  const own = Object.entries(ownPackages).find(([, dir]) =>
    declarationFile.startsWith(`${dir}/`)
  );
  if (own === undefined) {
    throw new Error(`${declarationFile} is none of the platform's own`);
  }
  const [name, dir] = own;
  return `${name}${declarationFile.slice(dir.length, -".d.ts".length)}`;
};

/**
 * Resolves the own declarations' imports among them: by package and its
 * exports, or by relative path, as the sources name each other (`./x.ts`,
 * `./x.js`, `./x`, `./dir`).
 */
const ownDeclarations = (declarations: Map<string, string>): RolldownPlugin => {
  const found = (file: string, importer: string, source: string): string => {
    if (!declarations.has(file)) {
      throw new Error(`No declaration of ${source} for ${importer}`);
    }
    return file;
  };
  return {
    name: "kit-own-declarations",
    resolveId: {
      order: "pre",
      handler: (source, importer) => {
        const named = ownSourceOf(source);
        if (named !== undefined) {
          return found(declarationOf(named), importer ?? "the kit", source);
        }
        if (importer === undefined || !source.startsWith(".")) {
          return declarations.has(source) ? source : null;
        }
        const target = path.join(path.dirname(importer), source);
        const candidates = [
          declarationOf(target),
          target.replace(/\.js$/u, ".d.ts"),
          target,
          `${target}.d.ts`,
          path.join(target, "index.d.ts"),
        ];
        return found(
          candidates.find((file) => declarations.has(file)) ?? target,
          importer,
          source
        );
      },
    },
    load: (id) => declarations.get(id) ?? null,
  };
};

/**
 * The type chunks of the own modules among `specifiers`, by their path in
 * the kit's types (`/node_modules/@grasp-os/runtime/src/app/react.d.ts`), with a
 * package.json for each own package that exports its modules' chunks
 * and nothing else. Other packages stay imports, resolved among the
 * kit's types.
 */
export const rollUpTypes = async (
  specifiers: readonly string[],
  replaced: Readonly<Record<string, string>>
): Promise<Record<string, string>> => {
  const own = specifiers.filter((specifier) => ownModuleOf(specifier));
  const entries = new Map(
    own.map((specifier) => [specifier, declarationOf(kitSourceOf(specifier))])
  );
  const declarations = emitOwnDeclarations(own, replaced);
  const bundle = await rolldown({
    input: Object.fromEntries(
      [...entries.values()].map((file) => [chunkPathOf(file), file])
    ),
    cwd: root,
    // The declarations plugin is this build's work by design: its timings
    // aren't worth a warning at every release.
    checks: { bundlerTimings: false },
    external: (id) =>
      !id.startsWith(".") &&
      !nativePath.isAbsolute(id) &&
      ownModuleOf(id) === undefined,
    plugins: [
      ownDeclarations(declarations),
      // Its input is declarations already (`emitOwnDeclarations`): no
      // generator runs, and oxc's is the one that needs no tsconfig.
      dts({ dtsInput: true, tsconfig: false, generator: "oxc" }),
    ],
  });
  const chunks: Record<string, string> = {};
  try {
    const { output } = await bundle.generate({
      format: "es",
      entryFileNames: "[name].d.ts",
      // A shared chunk goes beside its main module (rolldown names it by
      // that module's file), as `.shared.d.ts`: never an entry's name,
      // which the module may have (`index`, `workflow`). A chunk with no
      // module has nothing but its name to go by.
      chunkFileNames: ({ name, moduleIds }) => {
        const main =
          moduleIds.find((id) => path.basename(id) === `${name}.ts`) ??
          moduleIds[0];
        return main === undefined
          ? "@grasp-os/runtime/src/[name].shared.d.ts"
          : `${chunkPathOf(main)}.shared.d.ts`;
      },
    });
    for (const file of output) {
      if (file.type === "chunk") {
        chunks[`/node_modules/${file.fileName}`] = withoutDocComments(
          file.code
        );
      }
    }
  } finally {
    await bundle.close();
  }
  const manifests: Record<string, Record<string, string>> = {};
  for (const [specifier, file] of entries) {
    const { name, subpath } = ownModuleOf(specifier) ?? {
      name: "",
      subpath: "",
    };
    manifests[name] = {
      ...manifests[name],
      [subpath === "" ? "." : `./${subpath}`]:
        `.${chunkPathOf(file).slice(name.length)}.d.ts`,
    };
  }
  for (const [name, exported] of Object.entries(manifests)) {
    chunks[`/node_modules/${name}/package.json`] = JSON.stringify({
      name,
      type: "module",
      exports: exported,
    });
  }
  return chunks;
};

/**
 * What of `files` a program that imports each of `specifiers` reads, as
 * the isolate's check reads them (src/type-check.ts, on the same tsrs),
 * and its first error, if any: in the program, its entry or a type chunk.
 */
const readByKit = (
  files: Readonly<Record<string, string>>,
  specifiers: readonly string[]
): { read: Set<string>; error: TscDiagnostic | undefined } => {
  const entry = "/kit-types.ts";
  const memory = memoryFileSystem({
    ...files,
    [entry]: importing(specifiers),
    // Type chunks are checked too; the third-party declarations aren't.
    "/tsconfig.json": JSON.stringify({
      compilerOptions: { ...kitOptions, skipLibCheck: false },
      files: [entry],
    }),
  });
  const read = new Set<string>();
  const host: HostFileSystem = {
    readFile: (file) => {
      const bytes = memory.readFile(file);
      read.add(file);
      return bytes;
    },
    stat: (file) => memory.stat(file),
    readDir: (directory) => memory.readDir(directory),
    realpath: (file) => memory.realpath(file),
    writeFile: (file, data, append) => {
      memory.writeFile(file, data, append);
    },
    remove: (file) => {
      memory.remove(file);
    },
    chtimes: (file, atime, mtime) => {
      memory.chtimes(file, atime, mtime);
    },
  };
  const error = tsrs(host, "/tsconfig.json").find(
    ({ fileName }) =>
      fileName === undefined ||
      fileName === entry ||
      Object.keys(ownPackages).some((name) =>
        fileName.startsWith(`/node_modules/${name}/`)
      )
  );
  return { read, error };
};

/**
 * What a declaration's `specifier` resolves to among the packages on
 * disk, by its file's place in the kit's types: as TypeScript resolves it
 * with `moduleResolution: "bundler"` (the `types` condition, then the
 * `types` or `typings` field), and for a package with no types of its own,
 * by its DefinitelyTyped package (`react` is `@types/react`).
 */
const resolver = new ResolverFactory({
  conditionNames: ["types", "import"],
  mainFields: ["types", "typings"],
  extensions: [".d.ts", ".d.mts", ".d.cts"],
});

/** The package a bare specifier names: `@base-ui/react/button` is `@base-ui/react`. */
export const packageNameOf = (specifier: string): string =>
  specifier
    .split("/")
    .slice(0, specifier.startsWith("@") ? 2 : 1)
    .join("/");

const typedDeclaration = (name: string): string | undefined => {
  const found = resolver.sync(root, name).path;
  return found !== undefined && declaration.test(found)
    ? kitPathOf(realPath(found))
    : undefined;
};

const resolveType = (specifier: string): string | undefined => {
  const scoped = specifier.startsWith("@") ? 2 : 1;
  const [scope = "", ...rest] = specifier.split("/");
  const packageName = packageNameOf(specifier);
  const definitelyTyped = `@types/${scoped === 2 ? `${scope.slice(1)}__${rest[0] ?? ""}` : packageName}${specifier.slice(packageName.length)}`;
  return typedDeclaration(specifier) ?? typedDeclaration(definitelyTyped);
};

/**
 * Where `specifier` resolves among the kit's types `kept`: an own module
 * is its chunk, by the manifest `rollUpTypes` wrote; anything else is a
 * library's on disk (`resolveType`).
 */
export const resolveKitType = (
  kept: Readonly<Record<string, string>>,
  specifier: string
): string | undefined => {
  const own = ownModuleOf(specifier);
  if (own === undefined) {
    return resolveType(specifier);
  }
  const manifest = kept[`/node_modules/${own.name}/package.json`];
  const target =
    manifest === undefined
      ? undefined
      : exportTarget(
          manifestSchema.parse(JSON.parse(manifest)).exports ?? {},
          own.subpath === "" ? "." : `./${own.subpath}`
        );
  return target === undefined
    ? undefined
    : path.posix.join(`/node_modules/${own.name}`, target);
};

/**
 * What TypeScript reads of a package.json, beside its `exports`
 * (`resolutionManifest`): to resolve a module with `moduleResolution:
 * "bundler"`, and to name the package it is in, by its name, version and
 * its peers' versions.
 */
const resolutionFields = [
  "name",
  "version",
  "type",
  "types",
  "typings",
  "main",
  "tsconfig",
  "typesVersions",
  "imports",
  "peerDependencies",
];

/**
 * Whether an `exports` target leads to one of `kept`, from the package at
 * `dir`, in any of its conditions: the file itself, or the declaration
 * TypeScript reads for it (`./a.js` is typed by `./a.d.ts`).
 */
const leadsToKept = (
  target: unknown,
  dir: string,
  kept: Readonly<Record<string, string>>
): boolean =>
  typeof target === "string"
    ? [target, target.replace(/\.(?<format>[cm]?)js$/u, ".d.$<format>ts")].some(
        (file) => Object.hasOwn(kept, path.posix.join(dir, file))
      )
    : typeof target === "object" &&
      target !== null &&
      Object.values(target).some((each) => leadsToKept(each, dir, kept));

/**
 * The kit's package.json `file` with only what resolution reads of it:
 * the fields TypeScript reads (`resolutionFields`), and of its `exports`
 * every pattern and each subpath that leads to a file the check of the
 * kit read (`kept`). A subpath a check resolves leads to a file it then
 * reads, and no check reads a file the kit's didn't, so every check
 * resolves what it did. The rest was most of the kit's package.json
 * text, a date library's map of its functions alone 199 K characters,
 * parsed by every check that reached it (November 2026).
 */
const resolutionManifest = (
  file: string,
  text: string,
  kept: Readonly<Record<string, string>>
): string => {
  const manifest: unknown = JSON.parse(text);
  if (typeof manifest !== "object" || manifest === null) {
    return text;
  }
  const trimmed: Record<string, unknown> = {};
  for (const field of resolutionFields) {
    if (Object.hasOwn(manifest, field)) {
      trimmed[field] = Reflect.get(manifest, field);
    }
  }
  const exported: unknown = Reflect.get(manifest, "exports");
  if (exported !== undefined) {
    const dir = path.posix.dirname(file);
    trimmed.exports =
      typeof exported === "object" &&
      exported !== null &&
      Object.keys(exported).some((key) => key.startsWith("."))
        ? Object.fromEntries(
            Object.entries(exported).filter(
              ([subpath, target]) =>
                subpath.includes("*") ||
                subpath.endsWith("/") ||
                leadsToKept(target, dir, kept)
            )
          )
        : exported;
  }
  return JSON.stringify(trimmed);
};

/** The kit's types as `typeChunks` makes them: each file's text, by path. */
interface TypeChunks {
  readonly files: Readonly<Record<string, string>>;
  readonly resolved: Readonly<Record<string, string>>;
}

/**
 * The kit's types with the type chunks in place of the platform's own
 * sources (`sources`, as `collectTypes` collected them for `specifiers`),
 * and of everything else only what a check of the chunks reads: the
 * libraries that only the sources' insides imported go with them. Fails
 * the build should the chunks not type-check, or leave any of
 * `specifiers` unresolved.
 */
export const typeChunks = async (
  sources: Readonly<Record<string, string>>,
  specifiers: readonly string[],
  replaced: Readonly<Record<string, string>>
): Promise<TypeChunks> => {
  const libraries = Object.fromEntries(
    Object.entries(sources).filter(
      ([file]) =>
        !Object.keys(ownPackages).some((name) =>
          file.startsWith(`/node_modules/${name}/`)
        )
    )
  );
  const files = { ...libraries, ...(await rollUpTypes(specifiers, replaced)) };
  const { read, error } = readByKit(files, specifiers);
  if (error !== undefined) {
    throw new Error(
      `The kit's type chunks don't type-check: ${messageOf(error)}`
    );
  }
  const kept: Record<string, string> = Object.fromEntries(
    Object.entries(files).filter(([file]) => read.has(file))
  );
  // Where each module App code may import resolves from an App file: the
  // check maps exactly these names to these files (type-check.ts `paths`),
  // and nothing else of the kit.
  const resolved: Record<string, string> = {};
  for (const specifier of specifiers) {
    const found = resolveKitType(kept, specifier);
    if (found === undefined || !Object.hasOwn(kept, found)) {
      throw new Error(`The kit's types don't resolve ${specifier}`);
    }
    resolved[specifier] = found;
  }
  // Each package.json as far as resolution reads it, and a check of the
  // kit still reads every file it read: one it no longer reads is one
  // whose subpath the trim dropped, and its types would be `any`.
  for (const [file, text] of Object.entries(kept)) {
    if (path.posix.basename(file) === "package.json") {
      kept[file] = resolutionManifest(file, text, kept);
    }
  }
  const trimmed = readByKit(kept, specifiers);
  const lost = [...read].filter((file) => !trimmed.read.has(file));
  const gained = [...trimmed.read].filter((file) => !read.has(file));
  if (trimmed.error !== undefined || lost.length > 0 || gained.length > 0) {
    throw new Error(
      `The kit's trimmed package.json files change what a check reads: ${trimmed.error === undefined ? "" : `${messageOf(trimmed.error)}; `}no longer ${lost.join(", ") || "nothing"}, now ${gained.join(", ") || "nothing"}`
    );
  }
  return { files: kept, resolved };
};
