/**
 * How a build resolves and loads in a lock's layout (store.ts): every
 * import through a view that holds only the importing package's own
 * folder and the folders its lock edges lead to (view.ts), anything else
 * answered as a file that isn't there; every file loaded through the
 * layout's view. Beyond that, as the earlier isolate builder did: a URL
 * is never fetched; a page's React is the kit's, whose modules alone it
 * may name; Node.js's modules are refused by name; and an optional
 * dependency the lock lacks fails where the code loads it, as it would
 * where it isn't installed. Each refusal is kept (`refusals`) before the
 * build is stopped with it, so the builder says why in the package's own
 * words.
 */
import { readdirSync, realpathSync } from "node:fs";
import path from "node:path";

import {
  entryPackage,
  kitPeerPackages,
  kitPeers,
  needsNode,
  nodeModuleOf,
} from "@grasp-os/shared/packages";
import type { Plugin, ResolvedId } from "rolldown";

import type { BuildTarget } from "./settings.ts";
import { viewedResolver } from "./view.ts";
import type { ViewedResolver } from "./view.ts";

/** A URL rather than a path: anything with a scheme, or protocol-relative. */
const remote = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu;

/** The id of the module standing in for an optional dependency the lock lacks. */
const missingPrefix = "\0grasp-missing:";

/** The id of the module standing in for a file a browser field maps to nothing. */
export const emptyPrefix = "\0grasp-empty:";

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

/** The plugin for a build in the lock laid out at `lockDir` (store.ts), for `target`; the file each module it resolved is; and a file read as a module of the layout reads it. */
export const graspPlugin = (
  laidOut: string,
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
  const lockDir = realpathSync(laidOut);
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
  const resolvers = new Map<string, ViewedResolver>();
  /** The file each module an import resolved to is, by the module's id: its path. */
  const resolvedFiles = new Map<string, ResolvedFile>();
  const resolverFor = (
    from: { key: string; modules: string } | undefined
  ): ViewedResolver => {
    const key = from?.key ?? "";
    const modules = from?.modules ?? path.join(lockDir, "app", "node_modules");
    let resolver = resolvers.get(key);
    if (resolver === undefined) {
      resolver = viewedResolver(target, [modules, ...edgesOf(modules)]);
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
  /** What `from` gets for a `source` that resolves to no file it may reach: an optional dependency fails where it loads, anything else is refused. */
  const unresolved = (
    source: string,
    from: ReturnType<typeof versionOf>,
    who: string,
    kind: string
  ): { refusal: string } | { id: string } => {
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
        const answer = unresolved(source, from, who, extra.kind);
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
