/**
 * How a build resolves and loads in a lock's layout (store.ts): every
 * import through a view that holds only the importing package's own
 * folder and the folders its lock edges lead to (view.ts), anything else
 * answered as a file that isn't there; every file loaded through the
 * layout's view. Beyond that, as the earlier isolate builder did: a URL
 * is never fetched; a page's React is the kit's, whose modules alone it
 * may name; Node.js's modules are refused by name, but for those that
 * need no host, each bundled from the builder's own pure-JavaScript build
 * of it (`nodeShimOf`); and an optional
 * dependency the lock lacks fails where the code loads it, as it would
 * where it isn't installed. Each refusal is kept (`refusals`) before the
 * build is stopped with it, so the builder says why in the package's own
 * words.
 */
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import {
  entryPackage,
  kitPeerPackages,
  kitPeers,
  needsNode,
  nodeModuleOf,
  safeNodeModuleOf,
} from "@grasp-os/shared/packages";
import type {
  Plugin,
  PluginContext,
  PluginContextResolveOptions,
  ResolvedId,
} from "rolldown";

import { parseJson } from "./json.ts";
import type { BuildTarget } from "./settings.ts";
import { scopedResolver } from "./view.ts";
import type { ScopedResolver } from "./view.ts";

/** A URL rather than a path: anything with a scheme, or protocol-relative. */
const remote = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu;

/** The id of the module standing in for an optional dependency the lock lacks. */
const missingPrefix = "\0grasp-missing:";

/**
 * The id of the module a CommonJS `require` of one of Node.js's modules
 * that need no host gets: its stand-in's default, which is what Node.js's
 * own `require` returns (`EventEmitter` itself for `events`), never the
 * namespace an ES module is required as.
 */
const requiredPrefix = "\0grasp-node-required:";

/** The id of the module standing in for a file a browser field maps to nothing. */
export const emptyPrefix = "\0grasp-empty:";

/**
 * The builder's own modules standing in for Node.js's that need no host
 * (`safeNodeModules`), beside this file wherever it runs (src/node, and
 * the image's node/, image.ts): those whose build in @jspm/core reaches
 * past what it may (`process`'s tells a made-up machine's environment,
 * `timers` runs a string as code), or which it has none of a size a page
 * takes (`crypto`, whose build is 3.6 MB).
 */
const ownShims: ReadonlyMap<string, string> = new Map([
  ["crypto", "crypto.ts"],
  ["process", "process.ts"],
  ["timers", "timers.ts"],
  ["timers/promises", "timers-promises.ts"],
]);

/** The folder beside this file the builder's own modules standing in for Node.js's are in. */
export const shimFolderName = "node";

const shimFolder = path.join(import.meta.dirname, shimFolderName);

const builderRequire = createRequire(import.meta.url);

/** Folders the builder's Node.js shims and their own runtime deps may resolve from. */
const allowedShimRoots: readonly string[] = [
  realpathSync(shimFolder),
  ...["@jspm/core/nodelibs/buffer", "@noble/hashes/sha2.js"].flatMap(
    (specifier) => {
      try {
        const file = realpathSync(builderRequire.resolve(specifier));
        const marker = `${path.sep}node_modules${path.sep}`;
        const at = file.lastIndexOf(marker);
        if (at === -1) {
          return [];
        }
        const rest = file.slice(at + marker.length);
        const parts = rest.split(path.sep);
        const pkg = rest.startsWith("@")
          ? parts.slice(0, 2).join(path.sep)
          : (parts[0] ?? "");
        return pkg === "" ? [] : [file.slice(0, at + marker.length) + pkg];
      } catch {
        return [];
      }
    }
  ),
];

const isWithinShimRoot = (id: string): boolean => {
  try {
    const real = realpathSync(id);
    return allowedShimRoots.some(
      (root) => real === root || real.startsWith(root + path.sep)
    );
  } catch {
    return false;
  }
};

/**
 * What stands in for Node.js's module `module` (one of `safeNodeModules`),
 * resolved from the builder's own folder of them: its own (`ownShims`),
 * else @jspm/core's pure-JavaScript build, the browser polyfills bundlers
 * have long shipped (buffer, events, readable-stream, util, assert, url,
 * browserify-zlib and the rest), prebuilt as ES modules.
 */
const nodeShimOf = (module: string): string => {
  const own = ownShims.get(module);
  return own === undefined
    ? `@jspm/core/nodelibs/${module}`
    : path.join(shimFolder, own);
};

/** Whether `specifier` names a package rather than a path or a package's own import map. */
const isBare = (specifier: string): boolean =>
  !specifier.startsWith(".") &&
  !specifier.startsWith("/") &&
  !specifier.startsWith("#");

/**
 * Why `who` may not import `source`, which resolves to no file it may
 * reach: the same words whether a file is there outside what it may reach
 * or not there at all, so no answer says what the machine holds.
 */
const notIn = (who: string, source: string): string =>
  `${who} imports ${source}, which isn't in its package or the packages it depends on.`;

/**
 * Whether `resolved` for `source` is the kit's React on a page: external,
 * or, for a CommonJS require of it, exactly the module Rolldown's
 * external-require plugin stands in with for that name; never a file.
 */
const isKitReact = (source: string, resolved: ResolvedId | null): boolean =>
  resolved !== null &&
  (resolved.external !== false ||
    resolved.id === `builtin:esm-external-require-${source}`);
/** Whether `manifest` (a package.json) lets its package do without `name`. */
const isOptional = (manifest: unknown, name: string): boolean => {
  const named = (field: unknown): unknown =>
    typeof field === "object" && field !== null && Object.hasOwn(field, name)
      ? Reflect.get(field, name)
      : undefined;
  const field = (key: string): unknown =>
    typeof manifest === "object" && manifest !== null
      ? Reflect.get(manifest, key)
      : undefined;
  const peer = named(field("peerDependenciesMeta"));
  return (
    named(field("optionalDependencies")) !== undefined ||
    (typeof peer === "object" &&
      peer !== null &&
      Reflect.get(peer, "optional") === true)
  );
};

/** The names in folder `dir`, none if there is no such folder. */
const namesIn = (dir: string): string[] => {
  try {
    return readdirSync(dir);
  } catch {
    return [];
  }
};

/** The folder of package `name` that `modules` links to, followed through the link, if there is one. */
const edgeOf = (modules: string, name: string): string | undefined => {
  try {
    return realpathSync(path.join(modules, name));
  } catch {
    return undefined;
  }
};

/** Every package folder `modules` links to: an importer's lock edges. */
const edgesOf = (modules: string): string[] =>
  namesIn(modules)
    .flatMap((name) =>
      name.startsWith("@")
        ? namesIn(path.join(modules, name)).map((inner) => `${name}/${inner}`)
        : [name]
    )
    .flatMap((name) => edgeOf(modules, name) ?? []);

/** A file an import resolved to: where it is on the disk, and its text and its package.json, read through the view the import was resolved in. */
export interface ResolvedFile {
  readonly file: string;
  readonly text: () => string | undefined;
  /** Its package.json, as the resolver found it; none if it isn't JSON. */
  readonly manifest: () => unknown;
}

/** The plugin for a build in the lock installed at `installDir` (store.ts), for `target`; the file each module it resolved is; and a file read as a module of the layout reads it. */
export const graspPlugin = (
  installDir: string,
  target: BuildTarget,
  refusals: string[]
): {
  plugin: Plugin;
  resolvedFile: (id: string) => ResolvedFile | undefined;
  /**
   * The files the module `from` (a file of the layout) may reach, read
   * through the view it resolves its imports in: what a stylesheet or a
   * module points at relative to itself, which no import resolves. None
   * outside it.
   */
  filesSeenBy: (from: string) => {
    text: (file: string) => string | undefined;
    bytes: (file: string) => Uint8Array | undefined;
  };
} => {
  // As Rolldown names modules: by their real paths.
  const lockDir = realpathSync(installDir);
  /** The version (`name@version`) whose files `id` is one of, if any: its name, folder, and the `node_modules` its lock edges are in. */
  const versionOf = (
    id: string | undefined
  ):
    | { key: string; name: string; root: string; modules: string }
    | undefined => {
    if (id === undefined || !id.startsWith(lockDir + path.sep)) {
      return undefined;
    }
    const [folder = ""] = path.relative(lockDir, id).split(path.sep);
    const at = folder.lastIndexOf("@");
    const name = folder.slice(0, at).replace("+", "/");
    return at <= 0
      ? undefined
      : {
          key: `${name}@${folder.slice(at + 1)}`,
          name,
          root: path.join(lockDir, folder, "node_modules", name),
          modules: path.join(lockDir, folder, "node_modules"),
        };
  };
  /** The view each version (by key) resolves in, and the App's: its own folder of the layout and its lock edges'. */
  const resolvers = new Map<string, ScopedResolver>();
  /** The file each module an import resolved to is, by the module's id: its path. */
  const resolvedFiles = new Map<string, ResolvedFile>();
  const resolverFor = (
    from: { key: string; modules: string } | undefined
  ): ScopedResolver => {
    const key = from?.key ?? "";
    const modules = from?.modules ?? path.join(lockDir, "app", "node_modules");
    let resolver = resolvers.get(key);
    if (resolver === undefined) {
      resolver = scopedResolver(target, [modules, ...edgesOf(modules)]);
      resolvers.set(key, resolver);
    }
    return resolver;
  };
  const manifests = new Map<string, unknown>();
  /** The package.json of `from`'s own package, read through its view. */
  const manifestOf = (from: {
    key: string;
    root: string;
    modules: string;
  }): unknown => {
    if (!manifests.has(from.root)) {
      manifests.set(
        from.root,
        resolverFor(from).readJson(path.join(from.root, "package.json"))
      );
    }
    return manifests.get(from.root);
  };
  /**
   * The files of the modules standing in for Node.js's (`nodeShimOf`),
   * and every file they import: the builder's own, never of the lock.
   */
  const shims = new Set<string>();
  /**
   * `found` as a file standing in for one of Node.js's modules: the
   * module standing in for it by name (`nodeShimOf`), imported the way
   * `kind` says, or a file one of them imports. Read from the builder's
   * own install, never through a view, and never a file of the lock.
   */
  const shim = async (
    context: Pick<PluginContext, "resolve">,
    found: ResolvedId | string | null,
    kind: PluginContextResolveOptions["kind"]
  ): Promise<ResolvedId> => {
    const resolved =
      typeof found === "string"
        ? await context.resolve(found, path.join(shimFolder, "process.ts"), {
            kind,
            skipSelf: true,
          })
        : found;
    if (
      resolved === null ||
      resolved.external !== false ||
      resolved.id.startsWith(lockDir + path.sep) ||
      !isWithinShimRoot(resolved.id)
    ) {
      throw new Error(
        `${String(resolved?.id)} is no file of the builder's own.`
      );
    }
    const { id } = resolved;
    shims.add(id);
    resolvedFiles.set(id, {
      file: id,
      text: () => readFileSync(id, "utf-8"),
      manifest: () =>
        resolved.packageJsonPath === undefined
          ? undefined
          : parseJson(readFileSync(resolved.packageJsonPath, "utf-8")),
    });
    return resolved;
  };
  /** The module standing in for Node.js's `module`, imported the way `kind` says. */
  const nodeModule = async (
    context: Pick<PluginContext, "resolve">,
    module: string,
    kind: PluginContextResolveOptions["kind"]
  ): Promise<ResolvedId | string> => {
    if (kind !== "require-call") {
      return await shim(context, nodeShimOf(module), kind);
    }
    const id = `${requiredPrefix}${module}`;
    shims.add(id);
    return id;
  };
  /**
   * What `importer` gets for `source`, imported the way `kind` says, where
   * it is the builder's own: anything a file standing in for one of
   * Node.js's modules imports (its own files, the others, @noble/hashes),
   * and a `node:` import of one of those that need no host.
   */
  const ownModule = async (
    context: Pick<PluginContext, "resolve">,
    source: string,
    importer: string | undefined,
    kind: PluginContextResolveOptions["kind"]
  ): Promise<ResolvedId | string | undefined> => {
    const safe = safeNodeModuleOf(source);
    if (importer !== undefined && shims.has(importer)) {
      return await shim(
        context,
        safe === undefined
          ? await context.resolve(source, importer, { kind, skipSelf: true })
          : nodeShimOf(safe),
        kind
      );
    }
    return safe !== undefined && source.startsWith("node:")
      ? await nodeModule(context, safe, kind)
      : undefined;
  };
  /** Why `who` may not import `source` at all, before it is resolved. */
  const refusedOutright = (source: string, who: string): string | undefined => {
    const node = nodeModuleOf(source);
    if (source.startsWith("node:") && node !== undefined) {
      return needsNode(who, node);
    }
    if (remote.test(source)) {
      return `${who} imports ${source}, which is never fetched.`;
    }
    return target === "browser" &&
      isBare(source) &&
      kitPeerPackages.has(entryPackage(source)) &&
      !kitPeers.includes(source)
      ? `${who} imports ${source}, which the kit's React doesn't have.`
      : undefined;
  };
  /** What `from` gets for a `source` that resolves to no file it may reach: one of Node.js's modules that need no host its stand-in, an optional dependency fails where it loads, anything else is refused. */
  const unresolved = async (
    context: Pick<PluginContext, "resolve">,
    source: string,
    from: ReturnType<typeof versionOf>,
    who: string,
    kind: PluginContextResolveOptions["kind"]
  ): Promise<{ refusal: string } | { id: ResolvedId | string }> => {
    // A bare name of one of Node.js's modules that need no host, which
    // the lock doesn't give it: the builder's build of it.
    const safe = safeNodeModuleOf(source);
    if (safe !== undefined) {
      return { id: await nodeModule(context, safe, kind) };
    }
    const node = nodeModuleOf(source);
    if (node !== undefined) {
      return { refusal: needsNode(who, node) };
    }
    if (!isBare(source)) {
      return { refusal: notIn(who, source) };
    }
    const name = entryPackage(source);
    // Told by the lock alone, never by what a file is: a name it reaches
    // (its own, or one of its lock edges) that leads to no file it may
    // reach is not in it; any other is one it doesn't depend on.
    const reachable =
      name === from?.name ||
      edgeOf(
        from?.modules ?? path.join(lockDir, "app", "node_modules"),
        name
      ) !== undefined;
    if (from === undefined || !isOptional(manifestOf(from), name)) {
      return {
        refusal: reachable
          ? notIn(who, source)
          : `${who} imports ${name}, which it doesn't depend on in the lock.`,
      };
    }
    return kind === "import-statement"
      ? {
          refusal: `${who} needs ${name}, which the App's approved packages don't give it. Ask for ${name} as one of the App's packages.`,
        }
      : { id: `${missingPrefix}${source}` };
  };
  const plugin: Plugin = {
    name: "grasp",
    resolveId: {
      order: "pre",
      async handler(source, importer, extra) {
        // A name with a NUL in it is the mark of a module of the
        // builder's own (an entry's stand-in): one of Rolldown's entries,
        // which have no importer, the entry plugin's alone; anything that
        // imports one is refused.
        if (source.includes("\0") && importer === undefined) {
          return null;
        }
        const from = versionOf(importer);
        const who = from?.key ?? "The App";
        const refuse = (text: string): never => {
          refusals.push(text);
          return this.error(text);
        };
        if (source.includes("\0")) {
          return refuse(
            `${who} imports ${JSON.stringify(source)}, which has a null character no import may have.`
          );
        }
        const own = await ownModule(this, source, importer, extra.kind);
        if (own !== undefined) {
          return own;
        }
        const outright = refusedOutright(source, who);
        if (outright !== undefined) {
          return refuse(outright);
        }
        if (target === "browser" && kitPeers.includes(source)) {
          // The kit's React, left outside by the external-require plugin.
          const kit = await this.resolve(source, importer, {
            kind: extra.kind,
            skipSelf: true,
          });
          return isKitReact(source, kit)
            ? kit
            : refuse(`${who} imports ${source}, which is never fetched.`);
        }
        const view = resolverFor(from);
        const resolved = view.resolve(
          source,
          // The App's entries, from its own folder of the layout.
          from === undefined || importer === undefined
            ? path.join(lockDir, "app")
            : path.dirname(importer),
          extra.kind === "require-call" ? "require" : "import"
        );
        if (resolved?.file === false) {
          return { id: `${emptyPrefix}${source}`, moduleSideEffects: false };
        }
        if (resolved !== undefined) {
          const { file, packageJson } = resolved;
          resolvedFiles.set(file, {
            file,
            text: () => view.read(file),
            manifest: () =>
              packageJson === undefined
                ? undefined
                : view.readJson(packageJson),
          });
          return {
            id: file,
            external: false,
            ...(resolved.packageJson === undefined
              ? {}
              : { packageJsonPath: resolved.packageJson }),
          };
        }
        // Outside the view is as no file: one answer whether it is there
        // or not.
        const answer = await unresolved(this, source, from, who, extra.kind);
        return "refusal" in answer ? refuse(answer.refusal) : answer.id;
      },
    },
    load(id) {
      if (id.startsWith(missingPrefix)) {
        return `throw Object.assign(new Error(${JSON.stringify(`Cannot find module '${id.slice(missingPrefix.length)}': it is an optional dependency, which isn't installed.`)}), { code: "MODULE_NOT_FOUND" });`;
      }
      if (id.startsWith(emptyPrefix)) {
        return "";
      }
      if (id.startsWith(requiredPrefix)) {
        return `module.exports = require(${JSON.stringify(`node:${id.slice(requiredPrefix.length)}`)}).default;`;
      }
      if (!path.isAbsolute(id)) {
        // Another plugin's: an entry's stand-in, the kit's React.
        return null;
      }
      // Every file a build reads, read through the view an import found
      // it in: only what an import resolved to.
      const code = resolvedFiles.get(id)?.text();
      if (code === undefined) {
        return this.error(`${id} can't be read.`);
      }
      return code;
    },
  };
  return {
    plugin,
    resolvedFile: (id) => resolvedFiles.get(id),
    filesSeenBy: (from) => {
      const view = resolverFor(versionOf(from));
      return { text: view.read, bytes: view.bytes };
    },
  };
};
