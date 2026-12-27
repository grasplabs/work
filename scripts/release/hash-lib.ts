/**
 * Collection helpers for release bundles: read a build's modules, D1
 * migrations and static assets, each addressed by its contents. The hash
 * schemes are the manifest's (@grasp-os/shared/release), and the admin
 * verifies a release with the same code.
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

import { mapConcurrently } from "@grasp-os/shared/map-concurrently";
import { assetContentKey, sha256OfBytes } from "@grasp-os/shared/release";
import { z } from "zod";

/**
 * Files read and hashed at once: each holds its bytes, and an asset its
 * base64 too, until it's hashed.
 */
const COLLECT_CONCURRENCY = 8;

/** A file read into a release: its name, content address and bytes. */
export interface CollectedFile {
  /** Path relative to the directory it was collected from, POSIX-separated. */
  name: string;
  /** Full SHA-256 of the contents, hex. */
  sha256: string;
  /** Byte length. */
  size: number;
  /** The contents; never part of the manifest. */
  bytes: Buffer;
}

/** A Worker module the script-upload API understands. */
export interface CollectedModule extends CollectedFile {
  type: ModuleType;
}

/** One static asset in the assets-upload API's manifest. */
export interface AssetEntry {
  /** The asset content key (`assetContentKey`). */
  hash: string;
  size: number;
}

/** A built static-asset directory: the upload manifest plus deduplicated blobs. */
export interface CollectedAssets {
  /** `{ "/path": { hash, size } }`, the shape the assets-upload API takes. */
  manifest: Record<string, AssetEntry>;
  /** Contents by content key. */
  blobs: Map<string, Buffer>;
}

// Module types by extension, as core's `rules` bundle them: the Durable
// Object migrations (.sql) and the Grasp skills (SKILL.md) are text. A
// source map goes up with its module, as `wrangler deploy` uploads it
// (`upload_source_maps`), so Cloudflare's logs name real files and
// functions in a minified Worker's stack traces.
const MODULE_TYPES = {
  ".js": "esm",
  ".mjs": "esm",
  ".sql": "text",
  ".md": "text",
  ".txt": "text",
  ".wasm": "wasm",
  ".bin": "data",
  ".map": "sourcemap",
} as const;

/** A module type the script-upload API understands. */
export type ModuleType = (typeof MODULE_TYPES)[keyof typeof MODULE_TYPES];

const isModuleExtension = (
  extension: string
): extension is keyof typeof MODULE_TYPES =>
  Object.hasOwn(MODULE_TYPES, extension);

// What `wrangler deploy --dry-run --outdir` writes next to the modules.
const isDryRunExtra = (name: string): boolean => name === "README.md";

/** Every file under `dir`, relative and POSIX-separated, sorted; symlinks skipped as Wrangler does. */
const walkFiles = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, withFileTypes: true })
    .filter((entry) => entry.isFile())
    .map((entry) =>
      path
        .relative(dir, path.join(entry.parentPath, entry.name))
        .split(path.sep)
        .join("/")
    )
    .toSorted();

const readCollected = async (
  dir: string,
  name: string
): Promise<CollectedFile> => {
  const bytes = readFileSync(path.join(dir, name));
  return {
    name,
    sha256: await sha256OfBytes(bytes),
    size: bytes.length,
    bytes,
  };
};

const sourceMapSchema = z.looseObject({ sourcesContent: z.unknown() });

/**
 * A source map without the sources it embeds: Cloudflare remaps a stack
 * trace from the mappings and names alone, and the sources more than
 * triple core's map (47 MB against 14 MB), which Cloudflare caps at
 * 60 MiB.
 */
const withoutSources = (bytes: Buffer): Buffer<ArrayBuffer> => {
  const { sourcesContent: _sources, ...map } = sourceMapSchema.parse(
    JSON.parse(bytes.toString("utf-8"))
  );
  return Buffer.from(JSON.stringify(map));
};

const readModule = async (
  dir: string,
  name: string,
  type: ModuleType
): Promise<CollectedModule> => {
  if (type !== "sourcemap") {
    return { ...(await readCollected(dir, name)), type };
  }
  const bytes = withoutSources(readFileSync(path.join(dir, name)));
  return {
    name,
    sha256: await sha256OfBytes(bytes),
    size: bytes.length,
    bytes,
    type,
  };
};

/**
 * Reads a Worker's bundle directory (core's split bundle, apps/core/
 * build-steps/bundle.ts, or a `wrangler deploy --dry-run --outdir`): every
 * module, `mainModule` the one the upload names as its entry, with their
 * source maps when `sourceMaps` (the Worker's `upload_source_maps`). Fails on
 * an extension it doesn't know: a bundle shape this pipeline hasn't seen
 * needs a decision, not a guess.
 */
export const collectModules = async (
  outDir: string,
  { mainModule, sourceMaps }: { mainModule: string; sourceMaps: boolean }
): Promise<{ mainModule: string; modules: CollectedModule[] }> => {
  const names = walkFiles(outDir).filter(
    (name) => !(isDryRunExtra(name) || (!sourceMaps && name.endsWith(".map")))
  );
  const modules = await mapConcurrently(
    names,
    COLLECT_CONCURRENCY,
    async (name): Promise<CollectedModule> => {
      const extension = path.extname(name);
      if (!isModuleExtension(extension)) {
        throw new Error(
          `Unrecognised module in the dry-run output: ${name} (${outDir})`
        );
      }
      return await readModule(outDir, name, MODULE_TYPES[extension]);
    }
  );
  if (
    !modules.some(({ name, type }) => name === mainModule && type === "esm")
  ) {
    throw new Error(`Expected the ES module ${mainModule} in ${outDir}`);
  }
  return { mainModule, modules };
};

/** A D1 migrations directory's SQL files, in the order Wrangler applies them. */
export const collectSqlFiles = async (dir: string): Promise<CollectedFile[]> =>
  await mapConcurrently(
    walkFiles(dir).filter(
      (name) => !name.includes("/") && name.endsWith(".sql")
    ),
    COLLECT_CONCURRENCY,
    async (name) => await readCollected(dir, name)
  );

// Files Wrangler reads as configuration rather than serving: the release
// would ship them as plain assets, so they need a decision first.
const ASSET_CONFIG_FILES = new Set([
  ".assetsignore",
  "_headers",
  "_redirects",
  "_worker.js",
]);

/** Reads a built static-asset directory. */
export const collectAssets = async (
  distDir: string
): Promise<CollectedAssets> => {
  const names = walkFiles(distDir);
  const configFile = names.find((name) => ASSET_CONFIG_FILES.has(name));
  if (configFile !== undefined) {
    throw new Error(
      `${distDir}/${configFile} configures assets, which releases don't carry yet`
    );
  }
  const files = await mapConcurrently(
    names,
    COLLECT_CONCURRENCY,
    async (name) => {
      const bytes = readFileSync(path.join(distDir, name));
      return { name, bytes, hash: await assetContentKey(bytes, name) };
    }
  );
  const manifest: Record<string, AssetEntry> = {};
  const blobs = new Map<string, Buffer>();
  for (const { name, bytes, hash } of files) {
    manifest[`/${name}`] = { hash, size: bytes.length };
    blobs.set(hash, bytes);
  }
  return { manifest, blobs };
};

const sortKeysDeep = (value: unknown): unknown => {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (typeof value === "object" && value !== null) {
    return Object.fromEntries(
      Object.entries(value)
        .toSorted(([a], [b]) => (a < b ? -1 : 1))
        .map(([key, entry]) => [key, sortKeysDeep(entry)])
    );
  }
  return value;
};

/**
 * JSON with every object's keys sorted, so manifests diff cleanly and the
 * golden test is byte-stable. Arrays keep their order: migrations are
 * ordered.
 */
export const stableStringify = (value: unknown): string =>
  `${JSON.stringify(sortKeysDeep(value), null, 2)}\n`;
