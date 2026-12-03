/**
 * The JavaScript core imports as it starts, in a built release, checked
 * against `startupSizeBudget`: its main module and every module that one
 * imports statically, and those in turn, by the bytes the release ships.
 * Cloudflare compiles and runs only those at startup, and refuses an
 * upload whose startup takes over 1 s of CPU (10021,
 * https://developers.cloudflare.com/workers/platform/limits/#worker-startup-time);
 * a module behind an `await import()` waits for the request that needs it
 * (apps/core/bundle.ts). Unlike a time, a size measures the same on every
 * machine: a change that pulls more into core's startup fails its pull
 * request here, and says by how much. startup-time.ts times the whole.
 *
 * Usage: vp run release:startup-size <release dir> (the `--out` of release:build)
 */
import path from "node:path";
import { parseArgs } from "node:util";

import { moduleKey } from "@grasp-os/shared/release";
import { parseSync } from "oxc-parser";

import { verifyRelease } from "./manifest-lib.ts";
import type { VerifiedRelease } from "./manifest-lib.ts";

/**
 * The most JavaScript core may import as it starts, in bytes: its startup
 * imports took 6,829,647 bytes of the 10,860,237 it shipped once core
 * shipped in modules (December 2026). Just above that, so a change that
 * moves a feature's code into startup fails. Change it here, saying why in
 * the pull request.
 */
export const startupSizeBudget = 7_100_000;

/** The relative modules `source` imports or re-exports statically. */
const staticImportsOf = (name: string, source: string): string[] => {
  const { module, errors } = parseSync(name, source);
  const [error] = errors;
  if (error !== undefined) {
    throw new Error(`${name} doesn't parse: ${error.message}`);
  }
  return [
    ...module.staticImports.map(({ moduleRequest }) => moduleRequest.value),
    ...module.staticExports.flatMap(({ entries }) =>
      entries.flatMap(({ moduleRequest }) =>
        moduleRequest === null ? [] : [moduleRequest.value]
      )
    ),
  ].filter((request) => request.startsWith("./"));
};

/**
 * The JavaScript modules `worker` of `release` imports as it starts, each
 * with its size: its main module's static imports, followed through.
 */
export const startupModules = (
  { manifest, blobs }: VerifiedRelease,
  worker: string
): { name: string; size: number }[] => {
  const entry = manifest.workers[worker];
  if (entry === undefined) {
    throw new Error(`the release has no ${worker}`);
  }
  const scripts = new Map(
    entry.modules
      .filter(({ type }) => type === "esm")
      .map((module) => [module.name, module])
  );
  const reached = new Map<string, number>();
  const pending = [entry.mainModule];
  for (let name = pending.pop(); name !== undefined; name = pending.pop()) {
    const module = scripts.get(name);
    if (module === undefined || reached.has(name)) {
      continue;
    }
    reached.set(name, module.size);
    const bytes = blobs.get(moduleKey(module.sha256));
    if (bytes === undefined) {
      throw new Error(`the release lacks ${worker}'s ${name}`);
    }
    for (const request of staticImportsOf(name, bytes.toString("utf-8"))) {
      pending.push(path.posix.normalize(request));
    }
  }
  return [...reached].map(([name, size]) => ({ name, size }));
};

if (import.meta.main) {
  const { positionals } = parseArgs({ allowPositionals: true });
  const [releaseDir] = positionals;
  if (releaseDir === undefined) {
    throw new Error("usage: vp run release:startup-size <release dir>");
  }
  const release = await verifyRelease(path.resolve(releaseDir));
  const atStartup = startupModules(release, "core");
  const size = atStartup.reduce((sum, module) => sum + module.size, 0);
  const all = (release.manifest.workers.core?.modules ?? [])
    .filter(({ type }) => type === "esm")
    .reduce((sum, module) => sum + module.size, 0);
  console.info(
    `Core imports ${size.toLocaleString("en")} bytes of JavaScript as it starts, in ${atStartup.length} modules, of ${all.toLocaleString("en")} it ships (budget ${startupSizeBudget.toLocaleString("en")}).`
  );
  if (size > startupSizeBudget) {
    throw new Error(
      `Core imports ${size.toLocaleString("en")} bytes of JavaScript as it starts, over its budget of ${startupSizeBudget.toLocaleString("en")} (scripts/release/startup-size.ts): import what only some requests need with \`await import()\`.`
    );
  }
}
