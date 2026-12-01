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
   * For a check whose state the next check of the same request starts
   * from (an incremental one, tsc's `.tsbuildinfo`): the state the last
   * check left, if there is one. Without it, the check is whole and leaves
   * its state; with one that doesn't stand for this check (another
   * toolchain's, options' or files', or none at all), tsc checks whole as
   * well. Absent, the check keeps nothing.
   */
  readonly incremental?: { readonly state?: Uint8Array };
  /**
   * The files among `files` that may augment a module or the global scope
   * (`augmenting`): an incremental check's state stands only while each is
   * as it was (`typeCheck`).
   */
  readonly augmenting?: readonly string[];
}

const encoder = new TextEncoder();

/**
 * What may augment another module or the global scope, as TypeScript
 * writes it: `module` or `global` before a quoted name or a block, any
 * space or comment between (`declare module "./config" {`, `declare
 * global {`, a route tree's registration with the router). Also matches
 * where it is only words (in a string or a comment), which only makes a
 * check whole.
 */
const augmentation =
  /\b(?:module|global)(?:\s|\/\*[\s\S]*?\*\/|\/\/[^\n]*)*["'`{]/u;

/** The files of `files` that may augment (`augmentation`), when any does. */
const augmentingOf = (
  files: Readonly<Record<string, string>>
): { augmenting?: string[] } => {
  const augmenting = Object.keys(files)
    .filter((path) => augmentation.test(files[path] ?? ""))
    .toSorted();
  return augmenting.length === 0 ? {} : { augmenting };
};

/**
 * `target`'s check of `files`, as the checker's isolate takes it over
 * RPC: each file as the UTF-8 tsrs reads, encoded here once, the bytes
 * tsrs's `memoryFileSystem` would make of the text, and the files among
 * them that may augment (`augmentingOf`).
 */
export const typeCheckRequest = (
  files: Readonly<Record<string, string>>,
  { options, allowed }: TypeTarget = generatedTarget,
  unreported: readonly string[] = []
): TypeCheckRequest => ({
  files: Object.fromEntries(
    Object.entries(files).map(([path, text]) => [path, encoder.encode(text)])
  ),
  options,
  ...(allowed === undefined ? {} : { allowed: [...allowed] }),
  ...(unreported.length === 0 ? {} : { unreported: [...unreported] }),
  ...augmentingOf(files),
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

/**
 * Where an incremental check's state is (tsc's `tsBuildInfoFile`): beside
 * the check's tsconfig, where no App file can be (`checkedFile`).
 */
const statePath = "/tsconfig.tsbuildinfo";

/** `parts`, one array after another. */
const joined = (...parts: readonly Uint8Array[]): Uint8Array => {
  const all = new Uint8Array(
    parts.reduce((size, part) => size + part.length, 0)
  );
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
};

/** `length` as 4 bytes, big-endian. */
const lengthBytes = (length: number): Uint8Array => {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, length);
  return bytes;
};

/**
 * What an incremental check's state stands for besides what tsc keeps
 * of each file: each file that may augment (`augmenting`), by its path and
 * its bytes. tsc's state misses what an augmentation changes in the
 * module it augments, which keeps what it found though its types changed
 * (the augmenting file references the augmented one, never the other way
 * round); so a state stands only while every augmenting file is as it
 * was, which most writes leave so (the route tree changes only as pages
 * come and go).
 */
const witnessOf = (
  files: Readonly<Record<string, Uint8Array>>,
  augmenting: readonly string[]
): Uint8Array =>
  joined(
    ...augmenting.flatMap((path) => {
      const name = encoder.encode(path);
      const bytes = files[path] ?? new Uint8Array();
      return [lengthBytes(name.length), name, lengthBytes(bytes.length), bytes];
    })
  );

/** A state as a check leaves it: its witness's length, its witness (`witnessOf`), tsc's `.tsbuildinfo`. */
const stateOf = (witness: Uint8Array, buildInfo: Uint8Array): Uint8Array =>
  joined(lengthBytes(witness.length), witness, buildInfo);

/** Whether `one` and `other` hold the same bytes. */
const sameBytes = (one: Uint8Array, other: Uint8Array): boolean =>
  one.length === other.length && one.every((byte, at) => byte === other[at]);

/**
 * tsc's `.tsbuildinfo` of `state` (`stateOf`), when it stands for a check
 * whose augmenting files are `witness`; nothing for one that doesn't, or
 * isn't a state.
 */
const buildInfoOf = (
  state: Uint8Array | undefined,
  witness: Uint8Array
): Uint8Array | undefined => {
  if (state === undefined || state.length < 4) {
    return undefined;
  }
  const length = new DataView(
    state.buffer,
    state.byteOffset,
    state.byteLength
  ).getUint32(0);
  const end = 4 + length;
  return end <= state.length && sameBytes(state.subarray(4, end), witness)
    ? state.subarray(end)
    : undefined;
};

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
 * How far below a whole check of the same files a check from a state may
 * peak: it parses and binds every file as a whole check does, and checks
 * only what a change reached. Measured with this release's tsrs (December
 * 2026), whole against a check with nothing changed, the least a check
 * from a state does: 18.8 MB at 57.0 MB whole (200 files), 24.9 at 64.1,
 * 25.4 at 69.2 and 29.9 at 74.1 (parts of a 2,000-file App), about 0.4 of
 * the whole check; at the ceiling, 36 MiB. A check from a state that
 * peaks closer to the ceiling than that is checked again whole
 * (`nearCeiling`), so the gate's verdict is publishing's.
 */
export const incrementalMargin = 36 * 1024 * 1024;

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
  part: "pages" | "server"
): Diagnostic[] => {
  const folder = sharedFolder(checked);
  const files =
    checked.length === 1
      ? "1 file and what it imports"
      : `${checked.length.toLocaleString("en-US")} files and what they import`;
  const what =
    folder === ""
      ? `the App's ${part === "pages" ? "pages" : "server code"} (${files})`
      : `${folder} (${files})`;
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
 */
export const diagnosticsOfRun = (
  { exitCode, reply, stderr, memoryBytes }: TscRun,
  {
    files,
    root,
    unreported = [],
  }: {
    files: Readonly<Record<string, Uint8Array>>;
    root: string;
    unreported?: readonly string[];
  }
): Diagnostic[] => {
  const said = stderr.trim().split("\n")[0] ?? "";
  const because = said === "" ? "" : `: ${said}`;
  const others = new Set(unreported.map((path) => `/${path}`));
  if (exitCode === EXIT_CRASHED) {
    const checked = Object.keys(files).filter(
      (path) => !others.has(`/${path}`) && !isGeneratedPath(path)
    );
    const part = checkedPart(checked);
    if (part !== undefined && atTheCeiling(stderr, memoryBytes)) {
      return tooHeavy(checked, part);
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
  return all.flatMap((diagnostic): Diagnostic[] => {
    const severity = severities[diagnostic.category];
    const { fileName } = diagnostic;
    if (
      severity === undefined ||
      fileName?.startsWith(root) === true ||
      (fileName !== undefined && others.has(fileName))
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
  /** An incremental check's state, for the next (`TypeCheckRequest.incremental`): as tsc wrote it, or as it was given when tsc found nothing to write. */
  readonly state?: Uint8Array;
  /** Whether it checked from a state it was given that stood for it: only what a change reached, not whole. */
  readonly fromState?: true;
  /**
   * Whether, checked from a state, it peaked within `incrementalMargin` of
   * the ceiling: a whole check of the same files may go over it, so its
   * verdict is no whole check's (core checks again whole).
   */
  readonly nearCeiling?: true;
  /** How many files it read: the App's, the kit's it reached, its tsconfig. */
  readonly files: number;
  /** tsrs's peak WebAssembly memory, in bytes, its 4 MiB shadow stack included (tsrs-wasm/build.sh): at most `checkMemoryCeiling`. */
  readonly memoryBytes: number;
}

/**
 * What an incremental check that ran from `from` (tsc's `.tsbuildinfo`
 * it started from, if one stood for it) leaves for the next and says of
 * itself (`TypeCheckRun`). Only a run tsc ended leaves a state, as it
 * wrote it (`written`); one that wrote none found every file as `from`
 * has it, which stands.
 */
const stateOfRun = (
  { exitCode, memoryBytes }: { exitCode: number; memoryBytes: number },
  witness: Uint8Array,
  from: Uint8Array | undefined,
  written: Uint8Array | undefined
): Pick<TypeCheckRun, "state" | "fromState" | "nearCeiling"> => {
  const left = exitCode <= 2 ? (written ?? from) : undefined;
  return {
    ...(left === undefined ? {} : { state: stateOf(witness, left) }),
    ...(from === undefined ? {} : { fromState: true }),
    ...(from !== undefined &&
    memoryBytes > checkMemoryCeiling - incrementalMargin
      ? { nearCeiling: true }
      : {}),
  };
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
    incremental,
    augmenting = [],
  }: TypeCheckRequest
): TypeCheckRun => {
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
  const witness = witnessOf(files, augmenting);
  const from = buildInfoOf(incremental?.state, witness);
  if (from !== undefined) {
    memory[statePath] = from;
  }
  memory["/tsconfig.json"] = JSON.stringify({
    compilerOptions: {
      ...options,
      paths,
      // The kit's declarations are never checked (only App files'
      // diagnostics count), and skipping them is most of a check's time
      // and lets tsrs parse them lazily: only an App with declaration
      // files of its own, which must be checked, has the library checked
      // with them. The host's under `.grasp/` (an approved package's
      // `declare module` line, worker.ts `packageDeclarations`) are not
      // the App's: with them, a check took 32 to 51 MB more memory and
      // twice to four times the time (November 2026).
      skipLibCheck: !app.some(
        (path) =>
          path.endsWith(".d.ts") && !path.startsWith(hostGeneratedFolder)
      ),
      ...(incremental === undefined
        ? {}
        : { incremental: true, tsBuildInfoFile: statePath }),
    },
    files: app
      .filter((path) => !typesOnly.has(path))
      .map((path) => `./${path}`),
  });
  const errors: string[] = [];
  const decoder = new TextDecoder();
  const host = checkFileSystem(kit, root, memory);
  const read = new Set<string>();
  let state: Uint8Array | undefined;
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
      // The state as tsc writes it, copied out of tsrs's memory, which
      // goes with its instance.
      writeFile: (path, data, append) => {
        if (normalized(path) !== statePath) {
          host.writeFile(path, data, append);
          return;
        }
        state =
          append && state !== undefined
            ? joined(state, data)
            : new Uint8Array(data);
      },
    },
    {
      env: tsrsEnvironment,
      stderr: (chunk) => {
        errors.push(decoder.decode(chunk, { stream: true }));
      },
    }
  );
  return {
    diagnostics: diagnosticsOfRun(
      { exitCode, reply, stderr: errors.join(""), memoryBytes },
      { files, root, ...(unreported === undefined ? {} : { unreported }) }
    ),
    files: read.size,
    memoryBytes,
    ...(incremental === undefined
      ? {}
      : stateOfRun({ exitCode, memoryBytes }, witness, from, state)),
  };
};
