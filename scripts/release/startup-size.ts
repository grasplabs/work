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
import { z } from "zod";

import { verifyRelease } from "./manifest-lib.ts";
import type { VerifiedRelease } from "./manifest-lib.ts";

/**
 * The most JavaScript core may import as it starts, in bytes: its startup
 * imports took 6,838,778 bytes of the 10,873,862 it shipped once postal-mime
 * (93 KB, which a budget of 7,100,000 let in) left startup again (December
 * 2026). About 86 KB above that: room for the few kilobytes an ordinary
 * change adds to startup, so unrelated merges don't trip it for a long
 * while, yet under 93 KB, so a heavy package slipping into startup as
 * postal-mime did still fails. A budget with more room than the slip it
 * should catch would let that slip through. Change it here, saying why in
 * the pull request.
 */
export const startupSizeBudget = 6_925_000;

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
 * with its size: its main module's static imports, followed through. An
 * import of a module the release doesn't ship fails: Cloudflare would
 * refuse the upload.
 */
export const startupModules = (
  { manifest, blobs }: VerifiedRelease,
  worker: string
): { name: string; size: number }[] => {
  const entry = manifest.workers[worker];
  if (entry === undefined) {
    throw new Error(`the release has no ${worker}`);
  }
  const modules = new Map(entry.modules.map((module) => [module.name, module]));
  const reached = new Map<string, number>();
  const pending = [{ name: entry.mainModule, from: "the release's manifest" }];
  for (let next = pending.pop(); next !== undefined; next = pending.pop()) {
    const { name, from } = next;
    const module = modules.get(name);
    if (module === undefined) {
      throw new Error(`${from} imports ${name}, which ${worker} doesn't ship`);
    }
    if (module.type !== "esm" || reached.has(name)) {
      continue;
    }
    reached.set(name, module.size);
    const bytes = blobs.get(moduleKey(module.sha256));
    if (bytes === undefined) {
      throw new Error(`the release lacks ${worker}'s ${name}`);
    }
    for (const request of staticImportsOf(name, bytes.toString("utf-8"))) {
      pending.push({ name: path.posix.normalize(request), from: name });
    }
  }
  return [...reached].map(([name, size]) => ({ name, size }));
};

const sourceMapSchema = z.object({ sources: z.array(z.string()) });

/** The package or source folder of a source map's `source`. */
const placeOf = (source: string): string => {
  // pnpm's folder names the package even where its own source map names
  // its files oddly (drizzle-orm's `node_modules/src/…`).
  const installed = /\.pnpm\/(?<name>(?:@[^+/]+\+)?[^@/]+)@/u.exec(source);
  if (installed?.groups?.name !== undefined) {
    return installed.groups.name.replace("+", "/");
  }
  const at = source.lastIndexOf("node_modules/");
  if (at !== -1) {
    const [scope = "", name = ""] = source.slice(at + 13).split("/");
    return scope.startsWith("@") ? `${scope}/${name}` : scope;
  }
  const own =
    /(?<place>(?:apps|packages)\/[^/]+(?:\/src)?(?:\/[^/.]+(?=\/))?)/u.exec(
      source
    );
  return own?.groups?.place ?? source;
};

/**
 * What `module` of `worker` holds, from its source map: the packages and
 * folders it names the most sources of.
 */
const heldBy = (
  { manifest, blobs }: VerifiedRelease,
  worker: string,
  module: string
): string => {
  const map = manifest.workers[worker]?.modules.find(
    ({ name, type }) => name === `${module}.map` && type === "sourcemap"
  );
  const bytes =
    map === undefined ? undefined : blobs.get(moduleKey(map.sha256));
  if (bytes === undefined) {
    return "no source map";
  }
  const counts = new Map<string, number>();
  for (const source of sourceMapSchema.parse(
    JSON.parse(bytes.toString("utf-8"))
  ).sources) {
    const place = placeOf(source);
    counts.set(place, (counts.get(place) ?? 0) + 1);
  }
  return [...counts]
    .toSorted(([, a], [, b]) => b - a)
    .slice(0, 4)
    .map(([place, count]) => `${place} (${count} files)`)
    .join(", ");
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
    const largest = atStartup
      .toSorted((a, b) => b.size - a.size)
      .slice(0, 5)
      .map(
        ({ name, size: bytes }) =>
          `  ${name}: ${bytes.toLocaleString("en")} bytes, mostly ${heldBy(release, "core", name)}`
      );
    throw new Error(
      [
        `Core imports ${size.toLocaleString("en")} bytes of JavaScript as it starts, over its budget of ${startupSizeBudget.toLocaleString("en")} (scripts/release/startup-size.ts).`,
        "The largest modules it imports as it starts:",
        ...largest,
        "Move a heavy import that only some requests need behind `await import()` where it's used, so it loads in a chunk of its own when a request needs it.",
      ].join("\n")
    );
  }
}
