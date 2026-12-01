import { dependencyMaxPackages } from "@grasp-os/shared/dependencies";
import {
  packageErrors,
  resolveMetadataMaxBytes,
} from "@grasp-os/shared/packages";
import type { NpmMetadata } from "@grasp-os/shared/packages";

import { whenFree } from "./malware.ts";
import { latestOf } from "./pick.ts";

// Bounded registry metadata reading and paring for one resolution: enforces
// the 3-day maturity rule, SHA-512 integrity, read cap (checked before fetch),
// and deterministic retained-byte budget (checked once in `read()` before an
// entry is cached).

export const metadataConcurrency = 2;
const emptyMap: Record<string, string> = {};
const emptyArr: readonly string[] = [];

// Worst-case V8 retained heap for a no-dep ParedRelease (unique strings + array
// slack) measured ~351 B ASCII / ~561 B UTF-16; 256 B fixed plus 2 B per UTF-16
// code unit stays safely above actual retained heap across all shapes.
const releaseFixedBytes = 256;
const bytesPerChar = 2;
const mapBaseBytes = 64;
const mapEntryBytes = 48;
const optionalPeerBytes = 24;

export interface ParedRelease {
  readonly version: string;
  readonly integrity: string;
  readonly publishedAt: string;
  readonly license: string | null;
  readonly deprecated: boolean;
  readonly dependencies: Record<string, string>;
  readonly optionalDependencies: Record<string, string>;
  readonly peerDependencies: Record<string, string>;
  readonly optionalPeers: readonly string[];
}

export interface PackageMeta {
  readonly usable: readonly ParedRelease[];
  readonly tagged: ParedRelease | undefined;
}

export interface MetadataSource {
  npmMetadata: (name: string) => PromiseLike<NpmMetadata>;
}

interface MetadataReader {
  has: (name: string) => boolean;
  tagged: (name: string) => string | undefined;
  read: (name: string) => Promise<PackageMeta>;
  prefetch: (names: readonly string[]) => Promise<void>;
}

interface ParedEntry {
  meta: PackageMeta;
  bytes: number;
}

const mapBytes = (map: Record<string, string>): number => {
  let bytes = 0;
  for (const key in map) {
    if (Object.hasOwn(map, key)) {
      bytes +=
        mapEntryBytes + bytesPerChar * (key.length + (map[key]?.length ?? 0));
    }
  }
  return bytes > 0 ? mapBaseBytes + bytes : 0;
};

const pareMeta = (raw: NpmMetadata, matureBefore: number): ParedEntry => {
  const usable: ParedRelease[] = [];
  let bytes = bytesPerChar * raw.name.length;
  for (const v of raw.versions) {
    if (
      v.integrity === null ||
      v.publishedAt === null ||
      Date.parse(v.publishedAt) > matureBefore
    ) {
      continue;
    }
    const deps = mapBytes(v.dependencies);
    const opt = mapBytes(v.optionalDependencies);
    const peer = mapBytes(v.peerDependencies);
    bytes +=
      releaseFixedBytes +
      bytesPerChar *
        (v.version.length +
          v.integrity.length +
          v.publishedAt.length +
          (v.license?.length ?? 0)) +
      deps +
      opt +
      peer;
    for (const op of v.optionalPeers) {
      bytes += optionalPeerBytes + bytesPerChar * op.length;
    }
    usable.push({
      version: v.version,
      integrity: v.integrity,
      publishedAt: v.publishedAt,
      license: v.license,
      deprecated: v.deprecated,
      dependencies: deps === 0 ? emptyMap : v.dependencies,
      optionalDependencies: opt === 0 ? emptyMap : v.optionalDependencies,
      peerDependencies: peer === 0 ? emptyMap : v.peerDependencies,
      optionalPeers: v.optionalPeers.length === 0 ? emptyArr : v.optionalPeers,
    });
  }
  return { meta: { usable, tagged: latestOf(usable, raw.latest) }, bytes };
};

/** Bounded per-resolution metadata reader; releases all pared data on return. */
export const createMetadataReader = (
  connect: MetadataSource,
  matureBefore: number
): MetadataReader => {
  const cached = new Map<string, PackageMeta>();
  const pending = new Map<string, Promise<ParedEntry>>();
  let reads = 0;
  let retainedBytes = 0;

  const fetchOne = async (name: string): Promise<ParedEntry> => {
    const existing = pending.get(name);
    if (existing !== undefined) {
      return await existing;
    }
    if (reads >= dependencyMaxPackages) {
      throw packageErrors.create("package.quota", {
        limit: dependencyMaxPackages,
      });
    }
    reads += 1;
    const task = (async (): Promise<ParedEntry> =>
      pareMeta(
        await whenFree(async () => await connect.npmMetadata(name)),
        matureBefore
      ))();
    pending.set(name, task);
    return await task;
  };

  const read = async (name: string): Promise<PackageMeta> => {
    const existing = cached.get(name);
    if (existing !== undefined) {
      return existing;
    }
    let entry: ParedEntry;
    try {
      entry = await fetchOne(name);
    } finally {
      pending.delete(name);
    }
    if (retainedBytes + entry.bytes > resolveMetadataMaxBytes) {
      throw packageErrors.create("package.quota", {
        limit: resolveMetadataMaxBytes,
      });
    }
    retainedBytes += entry.bytes;
    cached.set(name, entry.meta);
    return entry.meta;
  };

  const prefetch = async (names: readonly string[]): Promise<void> => {
    const remaining = Math.max(0, dependencyMaxPackages - reads);
    const toFetch = [...new Set(names)]
      .filter((name) => !cached.has(name) && !pending.has(name))
      .slice(0, Math.min(metadataConcurrency, remaining));
    if (toFetch.length > 0) {
      await Promise.allSettled(toFetch.map(fetchOne));
    }
  };

  return {
    has: (name) => cached.has(name),
    tagged: (name) => cached.get(name)?.tagged?.version,
    read,
    prefetch,
  };
};
