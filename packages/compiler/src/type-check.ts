/**
 * Type-checks App files with tsrs (`@tsrs/wasm`), the Rust port of
 * TypeScript 7's checker, run as `tsc` over files in memory: the App's
 * files at `/<path>`, the kit's type chunks and the libraries they name
 * (`KitTypes`, build.ts) under `/node_modules`, and a tsconfig with the
 * target's options. Each check is a fresh instance of the module that
 * keeps nothing: it runs in an isolate of its own (checker.ts).
 *
 * With lazy declaration parsing (`TSRS_LAZY_DTS`), the part of tsrs's
 * `--fast` preset that saves its memory, and nothing else of it. tsrs
 * parses a declaration file's members only as they are read, and only in
 * a run that checks no declaration file (`skipLibCheck`, which `typeCheck`
 * sets unless the App has declaration files of its own: then every file
 * is parsed whole and checked). What the checker decides is the same; the
 * rest of the preset (checker scheduling and history, lazy members) can
 * add or remove diagnostics in known cases, and lazy declaration parsing
 * is "separate from lazy checker members" (tsrs's docs/USAGE.md,
 * "Performance options", in its repository at tag v0.20.1,
 * github.com/oxc-project/tsrs: the npm package ships no docs), so the
 * rest stays off. Every App fixture, kit demo and core test's check gave
 * the same diagnostics with it as without (November 2026; held by
 * build-type-check.test.ts), and it took a check of the `hello`
 * blueprint's pages from 130 MB of WebAssembly memory to 114 MB, of an
 * App at its limits from 167 MB to 134 MB.
 */
import { entryPackage, lockedKey } from "@grasp-os/shared/packages";
import {
  EXIT_CRASHED,
  makeRequest,
  memoryFileSystem,
  parseReply,
  runTsc,
} from "@tsrs/wasm/core";
import type {
  HostFileSystem,
  Diagnostic as TscDiagnostic,
} from "@tsrs/wasm/core";

import {
  appCodeKind,
  generatedModules,
  serverSdkImports,
  testExpect,
} from "./app-code.ts";
import { sdkEntries } from "./connector-imports.ts";
import type { Diagnostic } from "./diagnostic.ts";
import { hostGeneratedFolder, isGeneratedPath } from "./inputs.ts";
import { pageDataModel, pageReferences } from "./kit.ts";

/** A tsconfig's `compilerOptions`, as JSON. */
export type CompilerOptions = Readonly<Record<string, unknown>>;

/**
 * How App code is checked, as a tsconfig writes it. `build.ts` loads the
 * kit with the same options to collect the files a check reads, so both
 * must agree.
 */
export const compilerOptions = {
  target: "es2022",
  // `Symbol.dispose`: Cap'n Web's callbacks and stubs, which pages pass
  // to and get from their server, are disposable.
  lib: ["es2024", "dom", "esnext.disposable"],
  module: "esnext",
  moduleResolution: "bundler",
  jsx: "react-jsx",
  strict: true,
  // No `noUnusedLocals`: an unused name is the lint's (`no-unused-vars`,
  // ultracite-rules.ts and ultracite-plugins.ts), which keeps a draft from
  // being proposed. As a type error, one unused import mid-edit would stop
  // the build and the preview.
  // oxc compiles each file on its own.
  isolatedModules: true,
  allowImportingTsExtensions: true,
  noEmit: true,
  // Off, so the App's own declaration files are checked. Only App files'
  // diagnostics count, so the kit's declarations' don't (`typeCheck`).
  skipLibCheck: false,
  types: [],
  // The App's generated modules by their aliases: the references and
  // data model its pages import, and the constructors and `internal` tree
  // the server code their references' types read imports.
  paths: {
    [pageReferences.specifier]: [`./${pageReferences.path}`],
    [pageDataModel.specifier]: [`./${pageDataModel.path}`],
    "@server/_generated/server": [
      `./${generatedModules["@server/_generated/server"]}`,
    ],
    "@server/_generated/internal": [
      `./${generatedModules["@server/_generated/internal"]}`,
    ],
  },
} as const satisfies CompilerOptions;

/**
 * What a type check holds App files to: its options (the lib among them),
 * the bare names that map to App files, and the modules an App file may
 * resolve by name (`undefined`: any, for code the host generated alone).
 */
export interface TypeTarget {
  readonly options: CompilerOptions;
  readonly mapped: ReadonlySet<string>;
  readonly allowed?: ReadonlySet<string>;
}

/** Code the host generated, checked against its SDK as it imports it. */
export const generatedTarget: TypeTarget = {
  options: compilerOptions,
  mapped: new Set([pageReferences.specifier, pageDataModel.specifier]),
};

/** A page's files: the DOM's lib, the kit's modules (`allowed`). */
export const pageTarget = (allowed: ReadonlySet<string>): TypeTarget => ({
  options: compilerOptions,
  mapped: new Set([pageReferences.specifier, pageDataModel.specifier]),
  allowed,
});

/**
 * The libs an App's server code is checked with besides the language's:
 * a worker's globals (`setTimeout`, `crypto`, `TextEncoder`, `URL`,
 * `console`, …), as its isolate has them, and no DOM: no `window`,
 * `document` or `localStorage`. The worker lib also types `fetch`, which
 * the isolate has but can't use: it runs without network, and a call
 * fails there.
 */
export const serverLibs = ["webworker"];

/**
 * An App's server code of spec 8's layout (app-code.ts): no DOM, which
 * its isolate doesn't have, no JSX; the generated modules by their
 * aliases; and by name only the SDK's modules it and its generated
 * modules import.
 */
export const serverTarget = (
  generated: Readonly<Record<string, string>>,
  allowed: ReadonlySet<string>
): TypeTarget => {
  const { jsx: _jsx, ...options } = compilerOptions;
  return {
    options: {
      ...options,
      // Every file is a module of its own, as the build loads it: a file
      // without imports or exports shares nothing with the others, though
      // TypeScript would otherwise read it as a script whose names they see.
      moduleDetection: "force",
      lib: ["es2024", ...serverLibs, "esnext.disposable"],
      paths: Object.fromEntries(
        Object.entries(generated).map(([alias, path]) => [alias, [`./${path}`]])
      ),
    },
    mapped: new Set(Object.keys(generated)),
    allowed,
  };
};

/**
 * How an App's server code is type-checked: the
 * generated modules by their aliases, and by name the SDK's modules it
 * and they import: its root, the server constructors and their types,
 * and nothing else.
 */
export const appCodeTarget = serverTarget(
  generatedModules,
  new Set([
    ...serverSdkImports,
    // Its tests' (app-code.ts): what the source checks give tests alone.
    "@grasp-os/sdk/testing",
    testExpect.module,
  ])
);

/**
 * How a connector's source is type-checked: as an App's server code is
 * (a worker's globals, no DOM, no JSX, every file a module), with nothing
 * mapped, and by name only the SDK's connector entries, which the kit's
 * types carry (the compiler's build.ts `typed`).
 */
export const connectorTarget = serverTarget({}, new Set(sdkEntries));

/**
 * What the check reads of the kit (build.ts `typeChunks`): the type
 * chunks and the libraries they name, one file's UTF-8 after another in
 * one blob, where each is in it (`[offset, length]` by its path under
 * `/node_modules`), and where each module App code may import by name
 * resolves among them, as TypeScript resolves it from an App file. A
 * release ships the blob as it is (`compilerAssets.types`) and the rest as
 * JSON (`KitTypesIndex`, `compilerAssets.typesIndex`); a check reads a
 * file as a view into the blob, never a copy of it.
 */
export interface KitTypes {
  readonly blob: Uint8Array;
  readonly files: Readonly<Record<string, readonly [number, number]>>;
  readonly resolved: Readonly<Record<string, string>>;
}

/** `KitTypes` but for its blob: how a release ships the rest. */
export type KitTypesIndex = Omit<KitTypes, "blob">;

/** The kit's types of `files` (UTF-8, by path), one after another in one blob. */
export const kitTypesOf = (
  files: Readonly<Record<string, Uint8Array>>,
  resolved: Readonly<Record<string, string>>
): KitTypes => {
  const blob = new Uint8Array(
    Object.values(files).reduce((size, bytes) => size + bytes.length, 0)
  );
  const at: Record<string, [number, number]> = {};
  let offset = 0;
  for (const [path, bytes] of Object.entries(files)) {
    blob.set(bytes, offset);
    at[path] = [offset, bytes.length];
    offset += bytes.length;
  }
  return { blob, files: at, resolved };
};

/**
 * One type check: the App files it checks (paths relative to the App),
 * as UTF-8, and how. The files go to tsrs as they are: no string of them
 * is made on the way, in the checker or in core (`typeCheckRequest`).
 */
export interface TypeCheckRequest {
  readonly files: Readonly<Record<string, Uint8Array>>;
  readonly options: CompilerOptions;
  /** The modules App files may resolve by name; any, when absent. */
  readonly allowed?: readonly string[];
  /**
   * The files among `files` read for their types alone, whose own
   * diagnostics another check reports: a pages check's server code. None
   * is a root of the check: one is read only should a file it checks
   * import it, as TypeScript reads a project's dependencies.
   */
  readonly unreported?: readonly string[];
  /**
   * The files a pages check is the check of (check-parts.ts): what a
   * refusal at the ceiling names, and whose declaration files, if any, it
   * checks (`isAppDeclaration`). Absent for any other check, which checks
   * every file it reports.
   */
  readonly part?: readonly string[];
  /**
   * A check of a connector's own files (connector-check.ts), not an
   * App's: what a check that stopped says names the connector.
   */
  readonly connector?: true;
  /** The types of the App's approved packages, which core adds to a check of its pages or server code. */
  readonly packages?: PackageTypesRequest;
}

/**
 * The types of an App's approved packages, as core hands a check them
 * (the package builder's `src/types.ts`): its approved direct
 * dependencies (`packages`), how the packages link (the App's own and
 * their DefinitelyTyped types, `direct`; each package's, `edges`; an npm
 * alias as `<target>@<version>`, `lockedKey`), the packages typed
 * loosely, every entry of them as a module of no declared types, as they
 * have no types among the App's approved packages (`loose`), or as a
 * check with their types ran past its memory ceiling (`tooLarge`,
 * pages.ts `loosely`), and where
 * each package's declaration files and package.json are in the stored blob: one after
 * another, as `files` lists them by `<name@version>/<path>` and size,
 * the blob's size and SHA-256 beside it. The blob itself is never in the
 * request: the checker reads it from core in ranges (checker.ts).
 */
export interface PackageTypesRequest {
  readonly packages: readonly string[];
  readonly direct: Readonly<Record<string, string>>;
  readonly edges: Readonly<Record<string, Readonly<Record<string, string>>>>;
  readonly loose: readonly string[];
  readonly tooLarge?: readonly string[];
  readonly files: readonly (readonly [file: string, size: number])[];
  readonly size: number;
  readonly sha256: string;
}

/** `PackageTypesRequest` with its blob, as the checker read it. */
export interface PackageTypes extends PackageTypesRequest {
  readonly blob: Uint8Array;
}

/**
 * Whether `path` is one of the App's own declaration files, which a check
 * reads every declaration file whole to check (`skipLibCheck` off), the
 * kit's too: not the host's under `.grasp/`.
 */
export const isAppDeclaration = (path: string): boolean =>
  path.endsWith(".d.ts") && !path.startsWith(hostGeneratedFolder);

const encoder = new TextEncoder();

/**
 * `target`'s check of `files`, as the checker's isolate takes it over
 * RPC: each file as the UTF-8 tsrs reads, encoded here once, the bytes
 * tsrs's `memoryFileSystem` would make of the text.
 */
export const typeCheckRequest = (
  files: Readonly<Record<string, string>>,
  { options, allowed }: TypeTarget = generatedTarget,
  unreported: readonly string[] = [],
  part?: readonly string[]
): TypeCheckRequest => ({
  files: Object.fromEntries(
    Object.entries(files).map(([path, text]) => [path, encoder.encode(text)])
  ),
  options,
  ...(allowed === undefined ? {} : { allowed: [...allowed] }),
  ...(unreported.length === 0 ? {} : { unreported: [...unreported] }),
  ...(part === undefined ? {} : { part: [...part] }),
});

/** The type check of a connector's `files`, by path within its folder (`connectorTarget`). */
export const connectorCheckRequest = (
  files: Readonly<Record<string, string>>
): TypeCheckRequest => ({
  ...typeCheckRequest(files, connectorTarget),
  connector: true,
});

/** Where the kit's packages are, for a target that resolves any of them. */
const kitRoot = "/node_modules/";

/**
 * Where they are for a target that resolves only some (`allowed`): out of
 * reach of every App file's own lookup, which walks up its directories'
 * `node_modules` (no App path segment starts with a dot), so an App file
 * resolves by name only what `paths` maps (`allowed`, to where
 * `KitTypes.resolved` says), while the kit's own files resolve each other
 * as TypeScript does. A relative or absolute path into it is refused at
 * each file's compile, before its check counts (imports.ts).
 */
const hiddenKitRoot = "/.kit/node_modules/";

/** An App file a check reads: TypeScript, declarations included, by a path of `/` alone. */
const checkedFile = /^(?!\/)(?:[^/\\]+\/)*[^/\\]+\.tsx?$/u;

/**
 * What no App file's path holds: a place the check's own files are, or a
 * segment that would lead elsewhere as the file system reads it.
 */
const reservedSegment = /(?:^|\/)(?:node_modules|\.kit|\.{1,2})(?:\/|$)/u;

const severities: Partial<Record<number, Diagnostic["severity"]>> = {
  0: "warning",
  1: "error",
};

/**
 * What a page is told when it names `DataModel` of the data model it
 * imports (`pageDataModel`), which holds the records' types alone: the
 * schema's own types are server code's (`@server/_generated/dataModel`
 * there), and a page has no use for them beside `Doc` and `Id`. A
 * declaration file at the App's root is read by its pages' check too.
 */
const pageDataModelHint = `DataModel is the schema's own types, which only server code (server/) has. In a page, "${pageDataModel.specifier}" gives Doc, Id and TableNames: name a record with Doc<"table">, an ID with Id<"table"> and a field's type with Doc<"table">["field"]. A declaration file at the App's root is read by its pages too: keep what names DataModel in a file under server/.`;

/** TypeScript's "has no exported member" for a module (TS2305) and for a namespace (TS2694). */
const missingExport: ReadonlySet<number> = new Set([2305, 2694]);

/** Whether `diagnostic` says the pages' data model has no `DataModel`. */
const namesPageDataModel = ({ code, text }: TscDiagnostic): boolean =>
  missingExport.has(code) &&
  text.endsWith("has no exported member 'DataModel'.") &&
  (text.includes(`"${pageDataModel.specifier}"`) ||
    text.includes(`${pageDataModel.path.slice(0, -".ts".length)}"`));

/** A diagnostic's message and its chain, as TypeScript flattens them, one level of indent each. */
const flattened = (diagnostic: TscDiagnostic, indent = 0): string =>
  [
    indent === 0 ? "" : `\n${"  ".repeat(indent)}`,
    diagnostic.text,
    ...(diagnostic.messageChain ?? []).map((next) =>
      flattened(next, indent + 1)
    ),
  ].join("");

/** What tsrs is run with: lazy declaration parsing alone (see above). */
export const tsrsEnvironment = { TSRS_LAZY_DTS: "1" };

/** A path as tsrs's `memoryFileSystem` keys it: absolute, with no `.`, `..` or empty segment. */
const normalized = (path: string): string => {
  const parts: string[] = [];
  for (const part of path.replaceAll("\\", "/").split("/")) {
    if (part === "..") {
      parts.pop();
    } else if (part !== "" && part !== ".") {
      parts.push(part);
    }
  }
  return `/${parts.join("/")}`;
};

/** A kit's directories under each root, and what each holds (`kitDirectories`). */
type Directories = ReadonlyMap<string, ReadonlyMap<string, "f" | "d">>;

const directoriesOf = new WeakMap<KitTypes, Map<string, Directories>>();

/**
 * The directories of `kit`'s files where a check finds them (`root`), and
 * what each holds, made once per kit and root: an isolate's checks all
 * read the one kit (checker.ts), so none makes them again.
 */
const kitDirectories = (kit: KitTypes, root: string): Directories => {
  const byRoot = directoriesOf.get(kit) ?? new Map<string, Directories>();
  directoriesOf.set(kit, byRoot);
  const known = byRoot.get(root);
  if (known !== undefined) {
    return known;
  }
  const directories = new Map<string, Map<string, "f" | "d">>();
  for (const path of Object.keys(kit.files)) {
    const names = normalized(`${root}${path.slice(kitRoot.length)}`)
      .split("/")
      .slice(1);
    let directory = "/";
    for (const [index, name] of names.entries()) {
      const entries =
        directories.get(directory) ?? new Map<string, "f" | "d">();
      directories.set(directory, entries);
      entries.set(name, index === names.length - 1 ? "f" : "d");
      directory = `${directory === "/" ? "" : directory}/${name}`;
    }
  }
  byRoot.set(root, directories);
  return directories;
};

/**
 * The files a check reads: the App's (and its tsconfig) in tsrs's
 * `memoryFileSystem`, and the kit's under `root` through the index of
 * their directories (`kitDirectories`), answered as `memoryFileSystem`
 * answers them, in the same order (held by build-type-check.test.ts).
 * Its own looks at every file for each directory it is asked about: over
 * the kit's 1,500 files, that took about a quarter of a large App's
 * check. A file is read as the bytes it was handed, never copied: a
 * kit's as a view into its blob, made as it is read.
 */
export const checkFileSystem = (
  kit: KitTypes,
  root: string,
  app: Readonly<Record<string, Uint8Array | string>>
): HostFileSystem => {
  const directories = kitDirectories(kit, root);
  /** Where `at` (normalized) is in the kit's blob, if it is a kit file. */
  const kitFile = (at: string): readonly [number, number] | undefined =>
    at.startsWith(root)
      ? kit.files[`${kitRoot}${at.slice(root.length)}`]
      : undefined;
  const own = memoryFileSystem(app);
  const entriesOf = (at: string): ["f" | "d", string][] =>
    [...(directories.get(at) ?? [])].map(([name, kind]) => [kind, name]);
  return {
    ...own,
    readFile: (path) => {
      const found = kitFile(normalized(path));
      return found === undefined
        ? own.readFile(path)
        : kit.blob.subarray(found[0], found[0] + found[1]);
    },
    stat: (path) => {
      const at = normalized(path);
      const found = kitFile(at);
      if (found !== undefined) {
        return { kind: "f", size: found[1], mtimeNs: 0n };
      }
      return at !== "/" && directories.has(at)
        ? { kind: "d", size: 0, mtimeNs: 0n }
        : own.stat(path);
    },
    // The root holds both, the kit's first, as its files came first.
    readDir: (path) => {
      const at = normalized(path);
      if (at === "/") {
        return [...entriesOf(at), ...own.readDir(path)];
      }
      return directories.has(at) ? entriesOf(at) : own.readDir(path);
    },
  };
};

/** A refusal of the check as a whole: never a pass. */
const stopped = (message: string): Diagnostic[] => [
  { rule: "check", severity: "error", message },
];

/**
 * The most memory a check may grow to: tsrs.wasm's maximum
 * (tsrs-wasm/patches/max-memory.patch, which wasm.test.ts holds to this).
 */
export const checkMemoryCeiling = 90 * 1024 * 1024;

/**
 * What Rust's allocator says, before the module traps, of memory it
 * couldn't have: `bytes` more.
 */
const allocationFailed = /^memory allocation of (?<bytes>\d+) bytes failed$/mu;

/**
 * Whether a run that crashed ran into the ceiling: its allocator failed
 * for more memory than was left under it. A failure below it (the host
 * refused memory.grow for a reason of its own) isn't the App's limit, and
 * nor is a stack run out: how deep V8's stack lets a check go depends on
 * how far the isolate has compiled the module, and running past the
 * module's own stack is an access out of bounds, as a fault of tsrs's
 * would be. Those are stops (`stopped`), never kept, so the next build
 * checks again.
 */
const atTheCeiling = (stderr: string, memoryBytes: number): boolean => {
  const failed = allocationFailed.exec(stderr);
  return (
    failed !== null &&
    memoryBytes + Number(failed.groups?.bytes) > checkMemoryCeiling
  );
};

/** The folder `paths` share, `src/routes/` for `src/routes/a.tsx` and `src/routes/b/c.tsx`: empty when none. */
const sharedFolder = (paths: readonly string[]): string => {
  const [first, ...rest] = paths.map((path) => path.split("/").slice(0, -1));
  let shared = first ?? [];
  for (const folders of rest) {
    const differs = shared.findIndex((name, at) => folders[at] !== name);
    shared = differs === -1 ? shared : shared.slice(0, differs);
  }
  return shared.map((name) => `${name}/`).join("");
};

/** What a check of an App's own `checked` files was, by their kind: its pages, its server code, or neither. */
const checkedPart = (
  checked: readonly string[]
): "pages" | "server" | undefined => {
  if (checked.length === 0) {
    return undefined;
  }
  // Server code is checked with its tests, migrations and schema.
  if (checked.some((path) => appCodeKind(path) !== undefined)) {
    return "server";
  }
  return checked.every(
    (path) => path.startsWith("src/") || path.endsWith(".d.ts")
  )
    ? "pages"
    : undefined;
};

/**
 * The one finding of a check of the App's own `checked` files that ran
 * into the ceiling: an App's limit, as its files' sizes are (inputs.ts
 * `limitErrors`), so the build fails, the App runs its last build that
 * passed and publishing waits, and the same files with the same release
 * need as much again, so it is a verdict, kept like any. It names what
 * was checked, by the folder those files share, and what to do about it.
 */
const tooHeavy = (
  checked: readonly string[],
  part: "pages" | "server",
  /** Whether it is one part of the App's check (check-parts.ts): named by its files, as other parts share their folder. */
  named: boolean
): Diagnostic[] => {
  const folder = sharedFolder(checked);
  const files =
    checked.length === 1
      ? "1 file and what it imports"
      : `${checked.length.toLocaleString("en-US")} files and what they import`;
  let what = `${folder} (${files})`;
  if (named) {
    what = `${new Intl.ListFormat("en-US").format(checked)} (${files})`;
  } else if (folder === "") {
    what = `the App's ${part === "pages" ? "pages" : "server code"} (${files})`;
  }
  const advice =
    part === "pages"
      ? "Split the pages, or simplify the types they share."
      : "Simplify the types the server code and its tests share.";
  return [
    {
      rule: "limits",
      severity: "error",
      message: `The type check of ${what} needs more memory than one check may use. A type that keeps expanding, one very large type these files share or code nested very deeply is the usual cause. ${advice}`,
    },
  ];
};

/** Where JavaScript ends a line, as TypeScript counts lines. */
const lineBreak = /\r\n?|[\n\u2028\u2029]/u;

/**
 * An App file's text from the bytes it was checked as: the text it was
 * encoded from, its byte-order mark kept, and each lone surrogate (which
 * UTF-8 can't hold) U+FFFD, one UTF-16 unit for one, so an offset into
 * the text is the same offset into this.
 */
const textDecoder = new TextDecoder("utf-8", {
  fatal: false,
  ignoreBOM: true,
});

/** Where `position` (UTF-16 offset) is in `bytes` (UTF-8): 1-based. */
const lineAndColumn = (
  bytes: Uint8Array,
  position: number
): { line: number; column: number } => {
  const before = textDecoder.decode(bytes).slice(0, position).split(lineBreak);
  return {
    line: before.length,
    column: (before.at(-1)?.length ?? 0) + 1,
  };
};

/** Where a check declares the packages it types loosely: the host's, never the App's. */
const looseDeclarations = `${hostGeneratedFolder}packages.d.ts`;

/**
 * The most copies of packages a check places (`placedPackages`): a lock
 * holds at most 1,000 versions with its types-only part, which npm
 * installs as at most a few copies each.
 */
const placementsMax = 10_000;

/** A package's key and a file of it, from `<name@version>/<path>`. */
const packageFile = /^(?<key>(?:@[^/@]+\/)?[^/@]+@[^/]+)\/(?<path>[\s\S]+)$/u;

/**
 * The files of `packages` where TypeScript finds them from App code, as
 * npm lays packages out: the App's own under `/node_modules/<name>`, and
 * each package's own dependencies hoisted there too where no package of
 * that name is on the way up, else under the package's own
 * `node_modules` where the nearer one isn't the version the lock links,
 * so every package resolves what it imports to the version the lock
 * gives it, and a version several packages share is one copy, parsed
 * once. Never deeper than the lock goes: each package placed once at
 * each depth at most.
 */
const placedPackages = ({
  files,
  blob,
  direct,
  edges,
}: PackageTypes): Record<string, Uint8Array> => {
  const byKey = new Map<string, [string, Uint8Array][]>();
  let offset = 0;
  for (const [named, size] of files) {
    const bytes = blob.subarray(offset, offset + size);
    offset += size;
    const found = packageFile.exec(named)?.groups;
    if (found?.key !== undefined && found.path !== undefined) {
      byKey.set(found.key, [
        ...(byKey.get(found.key) ?? []),
        [found.path, bytes],
      ]);
    }
  }
  if (offset !== blob.byteLength) {
    throw new TypeError("The package types' files aren't their blob.");
  }
  const placed: Record<string, Uint8Array> = {};
  // What each `node_modules` holds, by name: the package key there.
  const folders = new Map<string, Map<string, string>>();
  const queue: [folder: string, key: string][] = [];
  let placements = 0;
  const place = (at: string, name: string, key: string): void => {
    // Copies past what any lock npm installs needs are left out: their
    // types unread, never a check held by how its packages link.
    placements += 1;
    if (placements > placementsMax) {
      return;
    }
    const held = folders.get(at) ?? new Map<string, string>();
    folders.set(at, held);
    held.set(name, key);
    const folder = `${at}/${name}`;
    for (const [path, bytes] of byKey.get(key) ?? []) {
      placed[`${folder}/${path}`] = bytes;
    }
    queue.push([folder, key]);
  };
  for (const [name, edge] of Object.entries(direct)) {
    place("/node_modules", name, lockedKey(name, edge));
  }
  for (let next = queue.shift(); next !== undefined; next = queue.shift()) {
    const [folder, key] = next;
    const depth = folder.split("/node_modules/").length;
    for (const [name, edge] of Object.entries(edges[key] ?? {})) {
      const wanted = lockedKey(name, edge);
      // The nearest `node_modules` up from `folder` holding `name`.
      const nearest = folder
        .split("/node_modules/")
        .map(
          (_, at, parts) =>
            `${parts.slice(0, parts.length - at).join("/node_modules/")}/node_modules`
        )
        .find((at) => folders.get(at)?.has(name) === true);
      if (nearest === undefined && byKey.has(wanted)) {
        // Hoisted, as npm installs it: one copy, which TypeScript reads once.
        place("/node_modules", name, wanted);
      } else if (
        byKey.has(wanted) &&
        folders.get(nearest ?? "")?.get(name) !== wanted &&
        depth <= Object.keys(edges).length
      ) {
        place(`${folder}/node_modules`, name, wanted);
      }
    }
  }
  return placed;
};

/**
 * The warning that what a file uses from `name` isn't type-checked, as it
 * has no types, or as they are too large to check (`tooLarge`): its own
 * where it is the one package typed that is (`alone`), else the App's
 * packages' together, as no one of them need be the cause.
 */
const untypedMessage = (
  name: string,
  tooLarge: "alone" | "together" | undefined
): string => {
  if (tooLarge === "alone") {
    return `${name}'s types are too large to check, so what this file uses from it isn't type-checked.`;
  }
  return tooLarge === "together"
    ? `The App's packages' types are too large to check together, so what this file uses from ${name} isn't type-checked.`
    : `${name} has no types among the App's approved packages, so what this file uses from it isn't type-checked.`;
};

/**
 * A warning in each of `reported` (App files, by path) for each package
 * typed loosely it imports an entry of: what it uses of that package isn't
 * type-checked, as it has no types among the App's approved packages
 * (`loose`), or as its types are too large to check (`tooLarge`).
 */
const looseWarnings = (
  files: Readonly<Record<string, Uint8Array>>,
  reported: readonly string[],
  { loose, tooLarge = [] }: Pick<PackageTypes, "loose" | "tooLarge">
): Diagnostic[] => {
  const tooLargeHow = tooLarge.length > 1 ? "together" : "alone";
  return reported.flatMap((path) => {
    const bytes = files[path];
    const text = bytes === undefined ? "" : textDecoder.decode(bytes);
    return [...new Set([...loose, ...tooLarge])].flatMap(
      (name): Diagnostic[] => {
        const imported = new RegExp(
          String.raw`(?:\bfrom\s*|\bimport\s*\(?\s*)["'](?<entry>${name.replaceAll(/[.*+?^${}()|[\]\\/]/gu, String.raw`\$&`)}(?:\/[^"'\s]*)?)["']`,
          "u"
        ).exec(text);
        const entry = imported?.groups?.entry;
        if (imported === null || entry === undefined) {
          return [];
        }
        return [
          {
            file: path,
            // Where the entry's name is, quoted.
            ...lineAndColumn(
              bytes ?? new Uint8Array(),
              imported.index + imported[0].length - entry.length - 2
            ),
            rule: "package-types",
            severity: "warning",
            message: untypedMessage(
              name,
              tooLarge.includes(name) ? tooLargeHow : undefined
            ),
          },
        ];
      }
    );
  });
};

/** What TypeScript says of an import it found no module or types for (TS2307, TS2882 for one only for what it does as it loads): the name imported. */
const unresolvedImport =
  /^Cannot find module (?:or type declarations for side-effect import of )?'(?<name>[^']+)'/u;

/**
 * `diagnostics`, an import of a typed package's (`typed`) that its types
 * don't cover (a subpath they leave out, one imported only for what it
 * does as it loads, an entry of a DefinitelyTyped package that lacks it)
 * said as a warning that it isn't type-checked, in place of the error:
 * what it imports is then typed as an untyped package's is, so a correct
 * App passes, and the import is all TypeScript failed on.
 */
const coveredOrWarned = (
  diagnostics: readonly Diagnostic[],
  typed: PackageTypes
): Diagnostic[] => {
  const loose = new Set([...typed.loose, ...(typed.tooLarge ?? [])]);
  const packages = new Set(typed.packages.filter((name) => !loose.has(name)));
  return diagnostics.map((diagnostic) => {
    const name =
      diagnostic.rule === "TS2307" || diagnostic.rule === "TS2882"
        ? unresolvedImport.exec(diagnostic.message)?.groups?.name
        : undefined;
    return name !== undefined && packages.has(entryPackage(name))
      ? {
          ...diagnostic,
          rule: "package-types",
          severity: "warning",
          message: `${entryPackage(name)}'s types don't cover ${name}, so what this file uses from it isn't type-checked.`,
        }
      : diagnostic;
  });
};

/**
 * Adds the App's packages' types to a check's `memory` where the check
 * reads them (a check whose App files resolve names only through `paths`,
 * as the packages sit where any lookup would find them), and declares
 * only the packages it types loosely, every entry of them (`"<name>/*"`),
 * as modules of no types, in place of
 * the compiler's declaration of every approved entry (worker.ts
 * `packageDeclarations`), which a check handed no types keeps as it is. A
 * check of the App's own declaration files, which checks every
 * declaration file it reads, keeps it too: their types would take it
 * past the ceiling, and the App code's parts check them.
 */
const withPackages = (
  memory: Record<string, Uint8Array | string>,
  packages: PackageTypes | undefined,
  typesRead: boolean
): PackageTypes | undefined => {
  const typed = typesRead ? packages : undefined;
  if (typed !== undefined) {
    Object.assign(memory, placedPackages(typed));
    memory[`/${looseDeclarations}`] = [
      ...new Set([...typed.loose, ...(typed.tooLarge ?? [])]),
    ]
      .flatMap((name) => [
        `declare module ${JSON.stringify(name)};`,
        `declare module ${JSON.stringify(`${name}/*`)};`,
      ])
      .join("\n");
  }
  return typed;
};

/** One run of tsc as `typeCheck` reads it: its exit, its JSON reply, what it said on stderr and the memory it grew to. */
export interface TscRun {
  readonly exitCode: number;
  readonly reply: Uint8Array;
  readonly stderr: string;
  readonly memoryBytes: number;
}

/**
 * What a run of tsc says of the App's `files`, the kit's files under
 * `root` left out. A run of the App's own pages or server code that ran
 * into the ceiling is the App's limit (`tooHeavy`); one that crashed
 * otherwise (a type that recurses past the stack), ended otherwise than
 * tsc ends, or failed without one error to say why is a refused check,
 * never a pass. So is a check of only the host's code (a generated
 * workflow's) that ran into the ceiling: no verdict on the App's.
 *
 * A check of the App's declaration files alone (`part`, check-parts.ts)
 * reports those files alone: it reads the rest of the App only as far as
 * they and the globals reach, and the checks that read each other file
 * whole report it.
 */
export const diagnosticsOfRun = (
  { exitCode, reply, stderr, memoryBytes }: TscRun,
  {
    files,
    root,
    unreported = [],
    part,
    connector = false,
  }: {
    files: Readonly<Record<string, Uint8Array>>;
    root: string;
    unreported?: readonly string[];
    part?: readonly string[];
    connector?: boolean;
  }
): Diagnostic[] => {
  const said = stderr.trim().split("\n")[0] ?? "";
  const because = said === "" ? "" : `: ${said}`;
  const others = new Set(unreported.map((path) => `/${path}`));
  const reported = Object.keys(files).filter((path) => !others.has(`/${path}`));
  // One part of several: other App files are reported beside its own.
  const ofSeveral =
    part !== undefined &&
    reported.some(
      (path) =>
        !part.includes(path) &&
        !isAppDeclaration(path) &&
        !isGeneratedPath(path)
    );
  if (exitCode === EXIT_CRASHED) {
    if (connector) {
      return atTheCeiling(stderr, memoryBytes)
        ? [
            {
              rule: "limits",
              severity: "error",
              message:
                "The type check of the connector's files needs more memory than one check may use. A type that keeps expanding, one very large type or code nested very deeply is the usual cause. Simplify the connector's types, or split a very large file.",
            },
          ]
        : stopped(
            `The type check stopped before it finished${because}. Simplify the connector's types (a type that recurses without end overflows the type checker).`
          );
    }
    const checked =
      part !== undefined && ofSeveral
        ? part
        : reported.filter((path) => !isGeneratedPath(path));
    const kind = checkedPart(checked);
    if (kind !== undefined && atTheCeiling(stderr, memoryBytes)) {
      return tooHeavy(checked, kind, ofSeveral);
    }
    return stopped(
      `The type check stopped before it finished${because}. Simplify the App's types (a type that recurses without end overflows the type checker).`
    );
  }
  let all: TscDiagnostic[];
  try {
    all = parseReply(reply);
  } catch {
    return stopped(`The type check's answer couldn't be read${because}.`);
  }
  // 0: no errors; 1 and 2: errors (with and without output). Anything
  // else (an invalid project), or a failure that names no error, checked
  // nothing.
  if (
    exitCode > 2 ||
    (exitCode !== 0 && !all.some(({ category }) => category === 1))
  ) {
    return stopped(
      `The type check couldn't run (tsc exited with ${exitCode})${because}.`
    );
  }
  const own = new Set(Object.keys(files).map((path) => `/${path}`));
  const declarationsOnly =
    part !== undefined && part.every((path) => isAppDeclaration(path))
      ? new Set(part.map((path) => `/${path}`))
      : undefined;
  return all.flatMap((diagnostic): Diagnostic[] => {
    const severity = severities[diagnostic.category];
    const { fileName } = diagnostic;
    if (
      severity === undefined ||
      fileName?.startsWith(root) === true ||
      (fileName !== undefined && others.has(fileName)) ||
      (fileName !== undefined &&
        declarationsOnly !== undefined &&
        !declarationsOnly.has(fileName))
    ) {
      return [];
    }
    const result: Diagnostic = {
      rule: `TS${diagnostic.code}`,
      severity,
      // A module of the kit by where it was before the check hid it.
      message: namesPageDataModel(diagnostic)
        ? pageDataModelHint
        : flattened(diagnostic).replaceAll(root, kitRoot),
    };
    // Anything but an App file (the tsconfig the check wrote) is the
    // program's own, about the App as a whole.
    if (fileName === undefined || !own.has(fileName)) {
      return [result];
    }
    const file = fileName.slice(1);
    // tsrs places every diagnostic in a file (`startPosition`, in UTF-16
    // units, as the web counts columns); its offset is read here only
    // should one come without.
    const at =
      diagnostic.startPosition === undefined
        ? lineAndColumn(files[file] ?? new Uint8Array(), diagnostic.pos)
        : {
            line: diagnostic.startPosition.line + 1,
            column: diagnostic.startPosition.character + 1,
          };
    return [{ ...result, file, ...at }];
  });
};

/** What one type check found, and what it took. */
export interface TypeCheckRun {
  readonly diagnostics: Diagnostic[];
  /** How many files it read: the App's, the kit's it reached, its tsconfig. */
  readonly files: number;
  /** tsrs's peak WebAssembly memory, in bytes, its 4 MiB shadow stack included (tsrs-wasm/build.sh): at most `checkMemoryCeiling`. */
  readonly memoryBytes: number;
}

/** `head` with the blob the checker read of it; none for a check without packages. */
const withBlob = (
  head: PackageTypesRequest | undefined,
  blob: Uint8Array | undefined
): PackageTypes | undefined => {
  if (head === undefined) {
    return undefined;
  }
  if (blob === undefined) {
    throw new TypeError("A check of package types needs their blob.");
  }
  return { ...head, blob };
};

/**
 * Type-checks the App files of `request` (paths relative to the App, e.g.
 * `src/routes/index.tsx`) against `kit`, with tsrs's `module`, and the App's
 * own declaration files among them, which are checked too. Only the App
 * files' diagnostics and the program's own count, never the kit's. A run
 * that ran into the ceiling, crashed or ended otherwise than tsc ends is
 * a failed check, never a pass (`diagnosticsOfRun`).
 */
export const typeCheck = (
  module: WebAssembly.Module,
  kit: KitTypes,
  {
    files,
    options,
    allowed,
    unreported,
    part,
    packages: head,
    connector,
  }: TypeCheckRequest,
  /** The blob of the request's package types, as the checker read it (checker.ts). */
  packagesBlob?: Uint8Array
): TypeCheckRun => {
  const packages = withBlob(head, packagesBlob);
  const app = Object.keys(files);
  const strays = app.filter(
    (path) => !checkedFile.test(path) || reservedSegment.test(path)
  );
  if (strays.length > 0) {
    return {
      diagnostics: stopped(
        `The type check reads only the App's TypeScript files: ${strays.join(", ")} can't be one.`
      ),
      files: 0,
      memoryBytes: 0,
    };
  }
  const root = allowed === undefined ? kitRoot : hiddenKitRoot;
  /** The App's files and its tsconfig. */
  const memory: Record<string, Uint8Array | string> = {};
  const paths: Record<string, unknown> = {};
  if (allowed !== undefined) {
    for (const name of allowed) {
      const resolved = kit.resolved[name];
      if (resolved !== undefined) {
        paths[name] = [`.${root}${resolved.slice(kitRoot.length)}`];
      }
    }
  }
  // What App tests import as `vitest` is the SDK's module of its
  // `expect` (app-code.ts), here as at run time.
  if (Object.hasOwn(paths, testExpect.module)) {
    paths[testExpect.specifier] = paths[testExpect.module];
  }
  // Read only as far as the files checked import them (`unreported`).
  const typesOnly = new Set(unreported);
  const given = options.paths;
  Object.assign(paths, typeof given === "object" ? given : {});
  for (const [path, bytes] of Object.entries(files)) {
    memory[`/${path}`] = bytes;
  }
  const declarationsChecked = (part ?? app).some((path) =>
    isAppDeclaration(path)
  );
  const typed = withPackages(
    memory,
    packages,
    allowed !== undefined && !declarationsChecked
  );
  memory["/tsconfig.json"] = JSON.stringify({
    compilerOptions: {
      ...options,
      paths,
      // The kit's declarations are never checked (only App files'
      // diagnostics count), and skipping them is most of a check's time
      // and lets tsrs parse them lazily: only a check of the App's own
      // declaration files (`isAppDeclaration`), which must be checked, has
      // the library checked with them, and of an App's pages that is the
      // part of those files alone (check-parts.ts). Checked with the rest,
      // one line of `src/types.d.ts` took the 200-file App from 54 MB past
      // the ceiling (December 2026). The host's under `.grasp/` are never
      // the App's.
      skipLibCheck: !declarationsChecked,
    },
    files: [
      ...app.filter((path) => !typesOnly.has(path)),
      ...(typed !== undefined && !app.includes(looseDeclarations)
        ? [looseDeclarations]
        : []),
    ].map((path) => `./${path}`),
  });
  const errors: string[] = [];
  const decoder = new TextDecoder();
  const host = checkFileSystem(kit, root, memory);
  const read = new Set<string>();
  const { exitCode, reply, memoryBytes } = runTsc(
    module,
    makeRequest(["-p", "/tsconfig.json"], { cwd: "/", json: true }),
    {
      ...host,
      readFile: (path) => {
        const bytes = host.readFile(path);
        read.add(normalized(path));
        return bytes;
      },
    },
    {
      env: tsrsEnvironment,
      stderr: (chunk) => {
        errors.push(decoder.decode(chunk, { stream: true }));
      },
    }
  );
  const reported = (part ?? app).filter((path) => !typesOnly.has(path));
  const found = diagnosticsOfRun(
    { exitCode, reply, stderr: errors.join(""), memoryBytes },
    {
      files,
      root,
      ...(unreported === undefined ? {} : { unreported }),
      ...(part === undefined ? {} : { part }),
      ...(connector === undefined ? {} : { connector }),
    }
  );
  return {
    diagnostics:
      typed === undefined
        ? found
        : [
            ...coveredOrWarned(found, typed),
            ...looseWarnings(files, reported, typed),
          ],
    files: read.size,
    memoryBytes,
  };
};
