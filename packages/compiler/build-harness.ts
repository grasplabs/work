/**
 * The build as core, its tests and the dev watcher run it: a process that
 * writes a release into an assets directory and its version into a module.
 * Core has the version in its code and reads the release by it, so what
 * matters is that the two always agree, whoever builds and when.
 *
 * Shared by the build's test files (build-*.test.ts), split so they can
 * run apart, in CI's shards too: each starts a build or two of its own,
 * on top of the one release they share (`baseline`). Each file removes
 * its scratch directories after each test, with `afterEach(removeScratch)`.
 */
import { execFileSync, spawn } from "node:child_process";
import type { ChildProcess } from "node:child_process";
import { once } from "node:events";
import {
  cpSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

import { ownerName } from "./build-lock.ts";
import { compilerAssets, compilerLock } from "./src/kit.ts";
import type { KitTypes, KitTypesIndex } from "./src/type-check.ts";

const buildScript = path.join(import.meta.dirname, "build.ts");

const made: string[] = [];

/** The builds `startBuild` started, stopped by `removeScratch`. */
const running: ChildProcess[] = [];

/** An empty directory of this test's own. */
export const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), "grasp-compiler-"));
  made.push(dir);
  return dir;
};

/**
 * Stops the builds `startBuild` started that still run, then removes the
 * directories `scratch` made. A test that times out leaves its builds
 * running: its retry then ran four builds at once instead of two, slower
 * still, and the old ones went on to write their release into a scratch
 * directory removed under them, creating it again (a merge-queue run
 * whose race test timed out twice, November 2026). Killed outright: a
 * build stuck in its own code would ignore a request to stop, and
 * nothing it leaves is kept.
 */
export const removeScratch = async (): Promise<void> => {
  await Promise.all(
    running.splice(0).map(async (child) => {
      if (child.exitCode !== null || child.signalCode !== null) {
        return;
      }
      const exited = once(child, "exit");
      child.kill("SIGKILL");
      await exited;
    })
  );
  for (const dir of made.splice(0)) {
    rmSync(dir, { recursive: true, force: true });
  }
};

/** Builds into `assets`, as a process with `NODE_ENV` set to `mode`. */
export const build = (
  assets: string,
  versionModule: string,
  mode: string
): void => {
  execFileSync(process.execPath, [buildScript, assets, versionModule], {
    env: { ...process.env, NODE_ENV: mode },
    stdio: "pipe",
  });
};

/** Where build-baseline-setup.ts tells the tests the shared release goes. */
export const baselineVariable = "GRASP_COMPILER_BASELINE";

/**
 * The release a production build makes of these sources, with its version
 * module: built by the first test of the run that asks, and the same for
 * every test after it. A test reads it as it is, or builds on a copy
 * (`copyOfBaseline`): it is never built into again. Run without the
 * project's setup, each call builds one into a scratch directory.
 */
export const baseline = (): { assets: string; versionModule: string } => {
  const dir = process.env[baselineVariable] ?? scratch();
  const assets = path.join(dir, "assets");
  const versionModule = path.join(dir, "version.js");
  // The version module is written last, once its release is whole.
  if (!existsSync(versionModule)) {
    build(assets, versionModule, "production");
  }
  return { assets, versionModule };
};

/**
 * A copy of `baseline` in a scratch directory of this test's own, as a
 * build there would have left it: assets and version module.
 */
export const copyOfBaseline = (): {
  dir: string;
  assets: string;
  versionModule: string;
} => {
  const built = baseline();
  const dir = scratch();
  const assets = path.join(dir, "assets");
  const versionModule = path.join(dir, "version.js");
  cpSync(built.assets, assets, { recursive: true });
  cpSync(built.versionModule, versionModule);
  return { dir, assets, versionModule };
};

export const versionIn = (versionModule: string): string =>
  /"(?<version>[0-9a-f]+)"/u.exec(readFileSync(versionModule, "utf-8"))?.groups
    ?.version ?? "";

/**
 * The kit's types as the baseline release ships them (`types.bin` and its
 * index), as the checker's isolate reads them.
 */
export const baselineKitTypes = (): KitTypes => {
  const { assets, versionModule } = baseline();
  const release = path.join(
    assets,
    compilerAssets.directory(versionIn(versionModule))
  );
  const index: unknown = JSON.parse(
    readFileSync(path.join(release, compilerAssets.typesIndex), "utf-8")
  );
  return {
    // SAFETY: the release's own index, as build.ts writes it.
    // oxlint-disable-next-line typescript/no-unsafe-type-assertion -- see SAFETY
    ...(index as KitTypesIndex),
    blob: readFileSync(path.join(release, compilerAssets.types)),
  };
};

export const releasesIn = (assets: string): string[] =>
  readdirSync(path.join(assets, compilerAssets.directory(""))).toSorted();

/** A build into `assets` that runs on its own: resolves to its exit code. */
export const startBuild = (
  assets: string,
  versionModule: string
): { done: Promise<number | null> } => {
  const child = spawn(process.execPath, [buildScript, assets, versionModule], {
    stdio: "ignore",
  });
  running.push(child);
  const done = (async () => {
    const exited: unknown[] = await once(child, "exit");
    const [code] = exited;
    return typeof code === "number" ? code : null;
  })();
  return { done };
};

/**
 * Holds the lock of `assets` as a build would whose process is `pid`,
 * started at `started`; returns the lock.
 */
export const heldLock = (
  assets: string,
  pid: number,
  started: string
): string => {
  const lock = compilerLock(assets);
  mkdirSync(lock, { recursive: true });
  writeFileSync(path.join(lock, ownerName(pid, started)), "");
  return lock;
};

/** The files of the one release `assets` has, or what is wrong with it. */
export const wholeRelease = (
  assets: string,
  versionModule: string
): string[] => {
  const [release = "", ...others] = releasesIn(assets);
  return release === versionIn(versionModule) && others.length === 0
    ? readdirSync(
        path.join(assets, compilerAssets.directory(release))
      ).toSorted()
    : [`not one release named by the version: ${release}, ${others.join(",")}`];
};

export const releaseFiles = [
  compilerAssets.source,
  compilerAssets.kit,
  compilerAssets.kitFiles,
  compilerAssets.kitPreviewFiles,
  compilerAssets.kitCode,
  compilerAssets.workflowSdkModules,
  compilerAssets.serverSdkModules,
  compilerAssets.callRuntime,
  compilerAssets.hardening,
  compilerAssets.bundler,
  compilerAssets.specReader,
  compilerAssets.ultracite,
  compilerAssets.oxcWasm,
  compilerAssets.esbuildWasm,
  compilerAssets.checker,
  compilerAssets.types,
  compilerAssets.typesIndex,
  compilerAssets.tsrsWasm,
  compilerAssets.tsrsNotice,
].toSorted();

/**
 * Releases in `assets` put there by other builds, the first `fromNowMs`
 * from now and each a minute newer than the last.
 */
export const earlierReleases = (
  assets: string,
  names: string[],
  fromNowMs: number
): void => {
  const releases = path.join(assets, compilerAssets.directory(""));
  const first = Date.now() + fromNowMs;
  for (const [index, name] of names.entries()) {
    const release = path.join(releases, name);
    mkdirSync(release, { recursive: true });
    const at = new Date(first + index * 60_000);
    utimesSync(release, at, at);
  }
};
