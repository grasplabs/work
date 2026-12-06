/**
 * What core's global setup builds, kept by a hash of everything it is
 * built from, so a run whose inputs are byte for byte those of an earlier
 * build reuses that build instead of building again: the App compiler,
 * the extractor and connect's bundle took some 30 s of every CI shard's
 * start. CI restores it by this key (ci.yml), which test/prebuilt-key.ts
 * prints; locally the second run reuses the first's.
 */

import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  cpSync,
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

import { withBuildLock } from "../../../packages/compiler/build-lock.ts";

const repo = path.join(import.meta.dirname, "../../..");

/** Where the builds are kept, one directory per key. */
export const prebuiltRoot = path.join(
  import.meta.dirname,
  "../dist/test-prebuilt"
);

/**
 * Everything the builds read, relative to the repo, as git pathspecs: the
 * compiler and the kit it bundles, connect and its connectors (packages/),
 * the extractor, the assets the tests serve, the builds' own code, and the
 * dependencies. Wider than they need, never narrower: a change here only
 * builds again. Left out is only what no build reads, so that a change to
 * tests alone keeps the key, and a merge queue entry restores what main
 * saved: test files, the packages' test folders, connect's tests but its
 * fixtures (connectors the tests bundle), and Vitest's configs. A build
 * that starts to read one of them must name it here.
 */
export const prebuiltInputs = [
  "packages",
  "apps/connect",
  "apps/core/src/files/extractor",
  "apps/core/build-extractor.ts",
  "apps/core/src/codemode/sandbox.ts",
  "apps/core/src/codemode/asset.ts",
  "apps/core/build-codemode-sandbox.ts",
  "apps/core/build-connector-catalog.ts",
  "apps/core/src/connector-contracts.ts",
  "apps/core/src/connector-schema-check.ts",
  "apps/core/test/fixtures/assets",
  "apps/core/test/build-connect.ts",
  "apps/core/test/prebuilt.ts",
  "apps/core/test/run-node.ts",
  "apps/core/test/test-run.ts",
  "apps/core/package.json",
  "apps/core/tsconfig.json",
  "package.json",
  "pnpm-lock.yaml",
  "pnpm-workspace.yaml",
  "patches",
  "tsconfig.base.json",
  "tsconfig.json",
  "scripts/build-core-test-prebuilt.ts",
  ":(exclude,glob)**/*.test.ts",
  ":(exclude,glob)**/*.test.tsx",
  ":(exclude,glob)packages/*/test/**",
  ":(exclude,glob)packages/connectors/*/test/**",
  ":(exclude,glob)apps/connect/test/*",
  ":(exclude,glob)apps/connect/test/workerd/**",
  ":(exclude,glob)**/vite.config.ts",
  ":(exclude,glob)**/vite.*.config.ts",
] as const;

const git = (root: string, args: readonly string[]): Buffer =>
  execFileSync("git", args, { cwd: root, maxBuffer: 256 * 1024 * 1024 });

/**
 * The paths `git status --porcelain=v1 -z` names, sorted: each entry is
 * `XY path`, and a rename's or copy's (`R`, `C`) is followed by the path
 * it came from as a field of its own, which is skipped.
 */
const changedFiles = (status: string): string[] => {
  const fields = status.split("\0");
  const files: string[] = [];
  for (let at = 0; at < fields.length; at += 1) {
    const entry = fields[at] ?? "";
    if (entry.length > 3) {
      files.push(entry.slice(3));
      if (entry.startsWith("R") || entry.startsWith("C")) {
        at += 1;
      }
    }
  }
  return files.toSorted();
};

/**
 * The hash of the inputs as they are on disk in the checkout at `root`
 * (this repo's by default): the index's hash of each tracked file, and the
 * content of each file changed, added or removed since. Null outside a
 * git checkout, where nothing is reused.
 */
export const prebuiltKey = (root = repo): string | null => {
  const hash = createHash("sha256").update(process.version);
  try {
    hash.update(git(root, ["ls-files", "-s", "-z", "--", ...prebuiltInputs]));
    const changed = changedFiles(
      git(root, [
        "status",
        "--porcelain=v1",
        "-z",
        "--untracked-files=all",
        "--",
        ...prebuiltInputs,
      ]).toString()
    );
    for (const file of changed) {
      const full = path.join(root, file);
      hash.update(`\0${file}\0`);
      hash.update(existsSync(full) ? readFileSync(full) : "removed");
    }
  } catch {
    return null;
  }
  return hash.digest("hex").slice(0, 32);
};

/** What is kept: where each lives in a run, or in a build kept. */
export interface PrebuiltFiles {
  assets: string;
  versionModule: string;
  connectBundle: string;
}

/** Where each part of a build lives in `dir`, as it is kept. */
export const prebuiltFilesIn = (dir: string): PrebuiltFiles => ({
  assets: path.join(dir, "assets"),
  versionModule: path.join(dir, "compiler-version.js"),
  connectBundle: path.join(dir, "connect"),
});

const complete = "complete";

/** Copies the build kept under `key` into the run's places: whether there was one. */
export const restorePrebuilt = (key: string, files: PrebuiltFiles): boolean => {
  const kept = path.join(prebuiltRoot, key);
  if (!existsSync(path.join(kept, complete))) {
    return false;
  }
  // Marked as used before it is read, so no other run's pruning takes it
  // away meanwhile (`pruneKept`).
  const now = new Date();
  utimesSync(kept, now, now);
  rmSync(files.assets, { recursive: true, force: true });
  rmSync(files.connectBundle, { recursive: true, force: true });
  const from = prebuiltFilesIn(kept);
  for (const what of ["assets", "versionModule", "connectBundle"] as const) {
    mkdirSync(path.dirname(files[what]), { recursive: true });
    cpSync(from[what], files[what], { recursive: true });
  }
  return true;
};

/** How many builds are kept, the most recently used first. */
const keptBuilds = 3;

/**
 * How long a build no run used is kept past {@link keptBuilds}: far longer
 * than a run takes to copy one, so a run reading a build never has it
 * removed under it.
 */
const unusedForMs = 60 * 60_000;

/**
 * Removes the builds in `root` past the {@link keptBuilds} most recently
 * used, and any half-written one, once no run has used it for
 * {@link unusedForMs}. Other processes keep and prune the same builds
 * meanwhile: one gone by the time it is looked at is left alone.
 */
const pruneKept = (root: string): void => {
  const entries = readdirSync(root).flatMap((name) => {
    const full = path.join(root, name);
    const stat = statSync(full, { throwIfNoEntry: false });
    return stat === undefined ? [] : [{ name, full, usedAt: stat.mtimeMs }];
  });
  const builds = entries
    .filter(({ name }) => !name.startsWith("."))
    .toSorted((a, b) => b.usedAt - a.usedAt);
  const aside = entries.filter(({ name }) => name.startsWith("."));
  const unusedSince = Date.now() - unusedForMs;
  for (const { full, usedAt } of [...builds.slice(keptBuilds), ...aside]) {
    if (usedAt < unusedSince) {
      rmSync(full, { recursive: true, force: true });
    }
  }
};

/**
 * Builds into a directory of its own (`build`) what is kept under `key` in
 * `root`, unless it is kept already, and moves it in whole, so a run
 * reading the directory never sees half of it; a build that fails leaves
 * nothing. One build of a key at a time, across processes (build-lock.ts),
 * by a lock of its own beside `root`, never among the builds: whoever
 * waited finds it kept. Built in a directory named by the key alone, never
 * the process, so what a build writes of its paths is the same in every
 * build of the key. Other keys' builds stay for runs that still read
 * them; only long-unused ones go.
 */
export const keepPrebuilt = async (
  key: string,
  build: (dir: string) => Promise<void>,
  root = prebuiltRoot
): Promise<void> => {
  const kept = path.join(root, key);
  const lock = path.join(`${root}-locks`, key);
  await withBuildLock(lock, "core's test builds", async () => {
    if (existsSync(path.join(kept, complete))) {
      return;
    }
    const dir = path.join(root, `.${key}`);
    rmSync(dir, { recursive: true, force: true });
    mkdirSync(dir, { recursive: true });
    try {
      await build(dir);
      writeFileSync(path.join(dir, complete), key);
      rmSync(kept, { recursive: true, force: true });
      renameSync(dir, kept);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  pruneKept(root);
};

/** Removes the build kept under `key`: one made for one run alone. */
export const removePrebuilt = (key: string): void => {
  rmSync(path.join(prebuiltRoot, key), { recursive: true, force: true });
};
