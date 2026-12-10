/**
 * How an import in a lock's layout (store.ts) is resolved and its file
 * read: through a view of the disk that holds only the importing
 * package's own folder of the layout and the folders its lock edges lead
 * to. Anything else, whatever is there, is answered as a file that isn't:
 * the resolver's fallbacks see the same, so no resolution says what the
 * machine holds outside them. A link inside the view that leads out of it
 * is answered so too.
 */
import fs from "node:fs";
import path from "node:path";

import enhancedResolve from "enhanced-resolve";
import type { ResolveRequest } from "enhanced-resolve";

import { conditionsOf } from "./settings.ts";
import type { BuildTarget } from "./settings.ts";

const { CachedInputFileSystem, ResolverFactory } = enhancedResolve;

/** What an import resolves to: a file, a file a browser field maps to nothing (`false`), or none. */
export type Resolution =
  | {
      /**
       * Where it is on the disk, and the module it is: its real path
       * alone. A query or a fragment its import gave is dropped, as this
       * builder transforms nothing by them: one file is one module.
       */
      readonly file: string;
      /** The package.json of its package, which says its module type and its side effects. */
      readonly packageJson: string | undefined;
    }
  | { readonly file: false }
  | undefined;

/** How an import is made: by `import` (static or as it runs), or by `require`. */
export type ImportKind = "import" | "require";

/** Whether `at`, an absolute path, is `root` or inside it, for one of `roots`. */
const insideOf = (roots: readonly string[], at: string): boolean =>
  roots.some((root) => at === root || at.startsWith(root + path.sep));

/** A path outside the view, answered as one that isn't there. */
const missing = (at: string): NodeJS.ErrnoException =>
  Object.assign(new Error(`ENOENT: no such file or directory, '${at}'`), {
    code: "ENOENT",
    errno: -2,
    path: at,
  });

/** `text` without the byte order mark before it, as Rolldown's resolver reads a package.json. */
const withoutBom = (text: string): string => text.replace(/^\uFEFF/u, "");

/** The JSON `text` holds, a byte order mark before it read past; none if it isn't JSON. */
export const jsonOf = (text: string): unknown => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(withoutBom(text));
  } catch {
    // Not JSON: as none.
  }
  return parsed;
};

/** A view of the disk: the resolver's file system, and the reads of a file it resolved to. */
interface View {
  readonly fileSystem: InstanceType<typeof CachedInputFileSystem>;
  readonly read: (file: string) => string | undefined;
  readonly bytes: (file: string) => Uint8Array | undefined;
  readonly readJson: (file: string) => unknown;
}

/**
 * `node:fs`, seeing only what is inside `roots`: each method answers a
 * path outside them, or a link from inside them to outside, as one that
 * isn't there, before reading anything of it. Cached for the build, and
 * read by its synchronous calls (`useSyncFileSystemCalls`).
 */
const viewOf = (roots: readonly string[]): View => {
  /** Where each path inside the roots leads on the disk, once asked. */
  const real = new Map<string, string>();
  /** `at`, resolved, if it is inside the view on the disk too. */
  const viewed = (given: unknown): string => {
    const at = path.resolve(String(given));
    if (!insideOf(roots, at)) {
      throw missing(at);
    }
    let leads = real.get(at);
    if (leads === undefined) {
      leads = fs.realpathSync(at);
      real.set(at, leads);
    }
    if (!insideOf(roots, leads)) {
      throw missing(at);
    }
    return at;
  };
  /** `node:fs`'s synchronous `name`, inside the view. */
  const sync =
    (
      name:
        | "statSync"
        | "lstatSync"
        | "readdirSync"
        | "readFileSync"
        | "readlinkSync"
        | "realpathSync"
    ) =>
    (given: unknown, ...rest: unknown[]): unknown =>
      Reflect.apply(fs[name], fs, [viewed(given), ...rest]);
  /** The JSON of the file at `given`, inside the view, a byte order mark before it read past as Rolldown's resolver does. */
  const json = (given: unknown): unknown =>
    JSON.parse(withoutBom(fs.readFileSync(viewed(given), "utf-8")));
  const seen = {
    readJsonSync: json,
    statSync: sync("statSync"),
    lstatSync: sync("lstatSync"),
    readdirSync: sync("readdirSync"),
    readFileSync: sync("readFileSync"),
    readlinkSync: sync("readlinkSync"),
    realpathSync: sync("realpathSync"),
  };
  // SAFETY: each method is `node:fs`'s own of the same name, called with
  // the same arguments once its path is inside the view. Only the
  // synchronous ones: with `useSyncFileSystemCalls` the resolver calls the
  // cache's synchronous methods alone, and those call only these.
  // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
  const base = seen as ConstructorParameters<typeof CachedInputFileSystem>[0];
  const read = (file: string): string | undefined => {
    let text: string | undefined;
    try {
      text = fs.readFileSync(viewed(file), "utf-8");
    } catch {
      // Outside the view, or gone: no file to read.
    }
    return text;
  };
  const bytes = (file: string): Uint8Array | undefined => {
    let content: Uint8Array | undefined;
    try {
      content = new Uint8Array(fs.readFileSync(viewed(file)));
    } catch {
      // As `read`.
    }
    return content;
  };
  return {
    fileSystem: new CachedInputFileSystem(base, 60_000),
    read,
    bytes,
    readJson: (file) => {
      const text = read(file);
      return text === undefined ? undefined : jsonOf(text);
    },
  };
};

/** Imports resolved, and the files they resolve to read, inside one view. */
export interface ViewedResolver {
  /** What `source`, imported from folder `from` the way `kind` says, is. */
  readonly resolve: (
    source: string,
    from: string,
    kind: ImportKind
  ) => Resolution;
  /** The text of `file`, if it is inside the view on the disk too. */
  readonly read: (file: string) => string | undefined;
  /** The bytes of `file`, as `read`. */
  readonly bytes: (file: string) => Uint8Array | undefined;
  /** The JSON of `file`, a byte order mark before it read past, if it is inside the view and JSON. */
  readonly readJson: (file: string) => unknown;
}

/**
 * Resolves imports from inside the view of `roots` for `target`, as
 * Rolldown resolves for a page or a Worker, both built for browsers; and
 * reads what they resolve to through the same view.
 */
export const viewedResolver = (
  target: BuildTarget,
  roots: readonly string[]
): ViewedResolver => {
  const { fileSystem, read, bytes, readJson } = viewOf(roots);
  const resolverOf = (
    kind: ImportKind
  ): ReturnType<typeof ResolverFactory.createResolver> =>
    ResolverFactory.createResolver({
      fileSystem,
      useSyncFileSystemCalls: true,
      conditionNames: [...conditionsOf[target], kind],
      mainFields: ["browser", "module", "main"],
      aliasFields: ["browser"],
      exportsFields: ["exports"],
      importsFields: ["imports"],
      extensions: [".tsx", ".ts", ".jsx", ".js", ".json"],
      mainFiles: ["index"],
      symlinks: true,
    });
  const resolvers = {
    import: resolverOf("import"),
    require: resolverOf("require"),
  };
  const resolve: ViewedResolver["resolve"] = (source, from, kind) => {
    // Answered as it is called: its file system's calls are synchronous.
    const answered: { resolution?: Resolution } = {};
    // A package.json the resolver can't walk (nested past its stack) is
    // as one that leads nowhere.
    try {
      resolvers[kind].resolve(
        {},
        from,
        source,
        {},
        (
          failure: Error | null,
          found?: string | false,
          request?: ResolveRequest
        ) => {
          if (failure !== null || found === undefined) {
            answered.resolution = undefined;
          } else if (found === false) {
            answered.resolution = { file: false };
          } else {
            // The path as it is, never `found`: that one is escaped
            // (a `#` in a folder's name) and carries the query.
            answered.resolution =
              typeof request?.path === "string"
                ? {
                    file: request.path,
                    packageJson: request.descriptionFilePath,
                  }
                : undefined;
          }
        }
      );
    } catch {
      answered.resolution = undefined;
    }
    return answered.resolution;
  };
  return { resolve, read, bytes, readJson };
};
