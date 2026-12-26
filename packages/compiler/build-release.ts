// A release's files and version, put in the assets a server reads whole or
// not at all, and the older releases removed.

import { createHash } from "node:crypto";
import {
  existsSync,
  utimesSync,
  mkdirSync,
  mkdtempSync,
  writeFileSync,
  rmSync,
  renameSync,
  readdirSync,
  statSync,
} from "node:fs";

import type { KitBuild } from "./build-kit.ts";
import { path, dist, readText } from "./build-sources.ts";
import { kitFilePath, compilerAssets } from "./src/kit.ts";
import type { KitModules, KitFiles } from "./src/kit.ts";

/** Modules with a version that changes with any change to them. */
export const modulesOf = (code: Record<string, string>): KitModules => ({
  version: createHash("sha256")
    .update(JSON.stringify(code))
    .digest("hex")
    .slice(0, 16),
  modules: code,
});

/** The name of a kit file's code (`KitFiles`): the SHA-256 of its bytes, in hex. */
const fileNameOf = (code: string): string =>
  createHash("sha256").update(code).digest("hex");

/** The kit as pages load it (`KitFiles`): the file each name is, and which load only on demand. */
export const filesOf = ({ code, imports, lazy }: KitBuild): KitFiles => {
  const named = Object.fromEntries(
    Object.entries(code).map(([name, text]) => [name, fileNameOf(text)])
  );
  const files: Record<string, string> = { ...named };
  for (const [name, [held]] of Object.entries(imports)) {
    // An entry's import is the file that holds it.
    if (!Object.hasOwn(code, name) && held !== undefined) {
      files[name] = named[held] ?? "";
    }
  }
  const lazyFiles = lazy.flatMap((name) => named[name] ?? []).toSorted();
  return {
    version: createHash("sha256")
      .update(JSON.stringify({ files, lazy: lazyFiles }))
      .digest("hex")
      .slice(0, 16),
    files,
    lazy: lazyFiles,
  };
};

/**
 * The most files the two kits may ship, together, a file both have once.
 * Each is a static asset of the release, listed in its manifest twice,
 * uploaded and checked as it is published, and a request for a page that
 * loads it: a file per icon made them 3,758, and the manifest 1.6 MB, past
 * the 1 MB the admin took (26.11.953). They are some 60 (`kitChunks`).
 */
const kitFileBudget = 100;

/**
 * Each file of the kits' code, under the path a release keeps it at
 * (`kitFilePath`). Fails past `kitFileBudget`.
 */
export const kitChunkFiles = (
  ...builds: readonly KitBuild[]
): Record<string, string> => {
  const files = Object.fromEntries(
    builds.flatMap(({ code }) =>
      Object.values(code).map((text) => [kitFilePath(fileNameOf(text)), text])
    )
  );
  const count = Object.keys(files).length;
  if (count > kitFileBudget) {
    throw new Error(
      `The kits would ship ${count} files, more than the ${kitFileBudget} a release takes (kitFileBudget): put what made them in the kit's files (kitChunks), not a file each.`
    );
  }
  return files;
};

/** The module core imports the compiler's version from, as `#version`. */
export const releaseVersionModule = path.join(dist, "version.js");

/** The version a version module names, if it is there. */
export const versionIn = (file: string): string | undefined =>
  existsSync(file)
    ? /version = "(?<version>[0-9a-f]+)"/u.exec(readText(file))?.groups?.version
    : undefined;

/**
 * Puts a release's `files` in `assets`, whole or not at all: written next
 * to where they go and moved there in one step, so a server reading its
 * assets never finds some of a release's files without the others. A
 * release that is there already is left as it is, but for its directory's
 * time, which says it is the newest again (`pruneReleases`): the same
 * version is the same files, and a server may be reading them.
 */
export const writeRelease = (
  assets: string,
  version: string,
  files: Record<string, string | Uint8Array>
): void => {
  const release = path.join(assets, compilerAssets.directory(version));
  if (
    Object.keys(files).every((file) => existsSync(path.join(release, file)))
  ) {
    const now = new Date();
    utimesSync(release, now, now);
    return;
  }
  mkdirSync(path.dirname(release), { recursive: true });
  const written = mkdtempSync(path.join(assets, ".compiler-"));
  try {
    for (const [file, content] of Object.entries(files)) {
      mkdirSync(path.dirname(path.join(written, file)), { recursive: true });
      writeFileSync(path.join(written, file), content);
    }
    // Only what a build that was killed left of this release, if anything.
    rmSync(release, { recursive: true, force: true });
    renameSync(written, release);
  } finally {
    rmSync(written, { recursive: true, force: true });
  }
};

/**
 * How many releases a build leaves in the assets, the newest first. A dev
 * server reads the release it started on until it has reloaded, about a
 * second after a build writes a new version, and removing that release
 * fails its page builds. Three covers a server that hasn't reloaded while
 * two more builds finished: the watcher's (watch.ts), or core's own build
 * as the server starts next to it. Every build keeps as many, so no build
 * has to know whether a server is running. What a release ships is the one
 * it built: the release build empties the assets before core's build
 * (scripts/release/build-release.ts).
 */
const keptReleases = 3;

/**
 * Removes all but the `keptReleases` newest releases in `assets`, by the
 * time each was put there or last built again. This build's is the newest:
 * builds run one at a time (build-lock.ts). A release that goes while this
 * looks (a frontend build emptying the assets) is skipped.
 */
export const pruneReleases = (assets: string): void => {
  const releases = path.join(assets, compilerAssets.directory(""));
  const found = readdirSync(releases).flatMap((name) => {
    try {
      return [{ name, at: statSync(path.join(releases, name)).mtimeMs }];
    } catch {
      return [];
    }
  });
  const newestFirst = found.toSorted((a, b) => b.at - a.at);
  for (const { name } of newestFirst.slice(keptReleases)) {
    rmSync(path.join(releases, name), { recursive: true, force: true });
  }
};
