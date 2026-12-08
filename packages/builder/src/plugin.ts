/**
 * What the builder holds a build to beyond plain resolution in a lock's
 * layout (store.ts), as the earlier isolate builder did: a URL is never
 * fetched; a page's React is the kit's, whose modules alone it may name;
 * nothing resolves outside the lock's layout; Node.js's modules are
 * refused by name; and an optional dependency the lock lacks fails where
 * the code loads it, as it would where it isn't installed. Each refusal is
 * kept (`refusals`) before the build is stopped with it, so the builder
 * says why in the package's own words.
 */
import { readdirSync, readFileSync, realpathSync } from "node:fs";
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

/** A URL rather than a path: anything with a scheme, or protocol-relative. */
const remote = /^(?:[a-z][a-z0-9+.-]*:|\/\/)/iu;

/** The id of the module standing in for an optional dependency the lock lacks. */
const missingPrefix = "\0grasp-missing:";

/** Whether `specifier` names a package rather than a path or a package's own import map. */
const isBare = (specifier: string): boolean =>
  !specifier.startsWith(".") &&
  !specifier.startsWith("/") &&
  !specifier.startsWith("#");

/** Why `who` may not import `source`: it is outside what it may reach. */
const outside = (who: string, source: string): string =>
  `${who} imports ${source}, which is outside its package and the packages it depends on.`;

/**
 * Why `who` may not import `source`, which resolves to no file it may
 * reach: the same words whether a file is there outside what it may reach
 * or not there at all, so no answer says what the machine holds.
 */
const notIn = (who: string, source: string): string =>
  `${who} imports ${source}, which isn't in its package or the packages it depends on.`;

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

/** Whether `mapped`, a target a package.json maps to, is a path rather than a name. */
const isPath = (mapped: string): boolean =>
  !isBare(mapped) || path.isAbsolute(mapped);

/**
 * Every path `manifest` (a package.json) maps something of its package
 * to: its `main` and `module`, its `browser` field (a file, or each file
 * or name it maps), and every target of its `exports` and `imports`, in
 * every condition. A name it maps to (a browser field's or an import
 * map's bare name) is not a path, and leaves it to the lock.
 */
const manifestPaths = (manifest: unknown): string[] => {
  if (typeof manifest !== "object" || manifest === null) {
    return [];
  }
  const field = (key: string): unknown => Reflect.get(manifest, key);
  /** Each string of `value`, through objects and arrays: an `exports` or `imports` target, in every condition. */
  const targetsOf = (value: unknown): string[] => {
    if (typeof value === "string") {
      return [value];
    }
    if (typeof value !== "object" || value === null) {
      return [];
    }
    return Object.values(value).flatMap(targetsOf);
  };
  const browser = field("browser");
  return [
    ...[field("main"), field("module")].filter(
      (mapped): mapped is string => typeof mapped === "string"
    ),
    ...(typeof browser === "string" ? [browser] : []),
    ...(typeof browser === "object" && browser !== null
      ? Object.values(browser).filter(
          (mapped): mapped is string =>
            typeof mapped === "string" && isPath(mapped)
        )
      : []),
    ...targetsOf(field("exports")),
    ...targetsOf(field("imports")).filter(isPath),
  ];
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

/** The plugin for a build in the lock laid out at `lockDir` (store.ts), for `target`. */
export const graspPlugin = (
  laidOut: string,
  target: BuildTarget,
  refusals: string[]
): Plugin => {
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
  /**
   * The folders `source`, imported from `from` (or by the App's entries),
   * may resolve into: its own folder for a path; its own folder or any of
   * its lock edges' for its own import map (`#`); for a name, its own
   * folder (its own name, or a browser field mapping a name to its own
   * file) or the folder its own lock edge for that name leads to (a name
   * through `..` is refused before, by `leaves`).
   */
  const allowedFor = (
    source: string,
    from: { name: string; root: string; modules: string } | undefined
  ): string[] => {
    const modules = from?.modules ?? path.join(lockDir, "app", "node_modules");
    if (source.startsWith("#")) {
      return from === undefined ? [] : [from.root, ...edgesOf(modules)];
    }
    if (!isBare(source)) {
      return [from?.root ?? lockDir];
    }
    const name = entryPackage(source);
    // Its own files, always (its own name, or a name its browser field
    // maps to a file of its own); another package, only through its edge.
    const own = from === undefined ? [] : [from.root];
    const edge = name === from?.name ? undefined : edgeOf(modules, name);
    return edge === undefined ? own : [...own, edge];
  };
  const manifests = new Map<string, unknown>();
  const manifestOf = (root: string): unknown => {
    if (!manifests.has(root)) {
      try {
        manifests.set(
          root,
          JSON.parse(readFileSync(path.join(root, "package.json"), "utf-8"))
        );
      } catch {
        manifests.set(root, undefined);
      }
    }
    return manifests.get(root);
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
  /**
   * Whether `source`, imported by `importer` (of version `from`), leaves
   * its package: an absolute path always, a relative one that climbs out
   * of its package's folder, a name through `..`. Told before anything
   * resolves it, so no answer says whether a file outside the packages
   * exists.
   */
  const leaves = (
    source: string,
    importer: string | undefined,
    from: ReturnType<typeof versionOf>
  ): boolean => {
    if (path.isAbsolute(source) || source.startsWith("file:")) {
      return true;
    }
    if (isBare(source) && source.split("/").includes("..")) {
      return true;
    }
    if (
      !source.startsWith(".") ||
      importer === undefined ||
      from === undefined
    ) {
      return false;
    }
    const at = path.resolve(path.dirname(importer), source);
    return at !== from.root && !at.startsWith(from.root + path.sep);
  };
  /**
   * Whether the package.json of the package at `root` maps anything out
   * of it (`manifestPaths`): an absolute path, a `file:` URL, or one that
   * climbs out of its folder. Told from the package.json alone, before
   * anything resolves through it, so no answer says whether a file it
   * names outside the packages exists, and no fallback builds instead.
   */
  const mapsOut = (root: string): boolean =>
    manifestPaths(manifestOf(root)).some((mapped) => {
      if (path.isAbsolute(mapped) || mapped.startsWith("file:")) {
        return true;
      }
      const at = path.resolve(root, mapped);
      return at !== root && !at.startsWith(root + path.sep);
    });
  /**
   * The packages whose package.json decides where `source`, imported from
   * `from` (or by the App's entries), resolves: its own, for its own files,
   * its import map and its browser field; and for a name, the package that
   * name leads to through its own lock edge.
   */
  const deciders = (
    source: string,
    from: ReturnType<typeof versionOf>
  ): string[] => {
    const own = from === undefined ? [] : [from.root];
    if (!isBare(source)) {
      return own;
    }
    const name = entryPackage(source);
    const edge =
      name === from?.name
        ? undefined
        : edgeOf(
            from?.modules ?? path.join(lockDir, "app", "node_modules"),
            name
          );
    return edge === undefined ? own : [...own, edge];
  };
  /**
   * Whether `resolved` for `source` is the kit's React on a page: external,
   * or, for a CommonJS require of it, exactly the module Rolldown's
   * external-require plugin stands in with for that name; never a file.
   */
  const isKitReact = (source: string, resolved: ResolvedId): boolean =>
    target === "browser" &&
    kitPeers.includes(source) &&
    (resolved.external !== false ||
      resolved.id === `builtin:esm-external-require-${source}`);
  /** Why `who` may not have `resolved` for `source`, or nothing: only the kit's React is left outside a build. */
  const refusedResolved = (
    source: string,
    who: string,
    resolved: ResolvedId
  ): string | undefined => {
    if (isKitReact(source, resolved)) {
      return undefined;
    }
    if (resolved.external === false || kitPeers.includes(source)) {
      return undefined;
    }
    const node = nodeModuleOf(source);
    return node === undefined
      ? `${who} imports ${source}, which is never fetched.`
      : needsNode(who, node);
  };
  /**
   * Whether `from` may reach `resolved` for `source`: the kit's React left
   * outside, or a file inside the lock's layout. A package reaches its own files by path, and other packages
   * only by name, through its own lock edges: by edge, never by where a
   * file is.
   */
  const reaches = (
    source: string,
    from: ReturnType<typeof versionOf>,
    resolved: ResolvedId
  ): boolean =>
    isKitReact(source, resolved) ||
    resolved.external !== false ||
    allowedFor(source, from).some((root) =>
      resolved.id.startsWith(root + path.sep)
    );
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
    if (from === undefined || !isOptional(manifestOf(from.root), name)) {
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
  return {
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
        if (
          leaves(source, importer, from) ||
          deciders(source, from).some(mapsOut)
        ) {
          return refuse(outside(who, source));
        }
        const resolved = await this.resolve(source, importer, {
          kind: extra.kind,
          skipSelf: true,
        });
        if (resolved !== null) {
          const refusal = refusedResolved(source, who, resolved);
          if (refusal !== undefined) {
            return refuse(refusal);
          }
          if (reaches(source, from, resolved)) {
            return resolved;
          }
        }
        // A file outside what it may reach is as no file: one answer
        // whether it is there or not.
        const answer = unresolved(source, from, who, extra.kind);
        return "refusal" in answer ? refuse(answer.refusal) : answer.id;
      },
    },
    load(id) {
      return id.startsWith(missingPrefix)
        ? `throw Object.assign(new Error(${JSON.stringify(`Cannot find module '${id.slice(missingPrefix.length)}': it is an optional dependency, which isn't installed.`)}), { code: "MODULE_NOT_FOUND" });`
        : null;
    },
  };
};
