import { dependencyMaxPackages } from "@grasp-os/shared/dependencies";
import {
  packageErrors,
  resolveMetadataMaxBytes,
} from "@grasp-os/shared/packages";
import type { NpmMetadata } from "@grasp-os/shared/packages";

import { whenFree } from "./malware.ts";
import { latestOf } from "./pick.ts";
import type { ReleaseSet } from "./pick.ts";

// Bounded registry metadata reading and paring for one resolution: enforces
// the 3-day maturity rule, SHA-512 integrity, read cap (checked before fetch),
// and deterministic retained-byte budget (accounted in fixed caller order).

const metadataConcurrency = 2;
const emptyMap: Record<string, string> = {};
const emptyArr: readonly string[] = [];

// Measured retained V8 heap for a no-dep ParedRelease is ~285 B; 192 B fixed
// plus string lengths (~125 B) stays safely above retained heap.
const releaseFixedBytes = 192;
const mapBaseBytes = 64;
const mapEntryBytes = 48;
const optionalPeerBytes = 24;

export interface ParedRelease {
  version: string;
  integrity: string;
  publishedAt: string;
  license: string | null;
  deprecated: boolean;
  dependencies: Record<string, string>;
  optionalDependencies: Record<string, string>;
  peerDependencies: Record<string, string>;
  optionalPeers: readonly string[];
}

export type PackageMeta = ReleaseSet<ParedRelease>;

export interface MetadataSource {
  npmMetadata: (name: string) => PromiseLike<NpmMetadata>;
}

export interface MetadataReader {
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
      bytes += mapEntryBytes + key.length + (map[key]?.length ?? 0);
    }
  }
  return bytes > 0 ? mapBaseBytes + bytes : 0;
};

const pareMeta = (raw: NpmMetadata, matureBefore: number): ParedEntry => {
  const usable: ParedRelease[] = [];
  let bytes = raw.name.length;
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
      v.version.length +
      v.integrity.length +
      v.publishedAt.length +
      (v.license?.length ?? 0) +
      deps +
      opt +
      peer;
    for (const op of v.optionalPeers) {
      bytes += optionalPeerBytes + op.length;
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
  return {
    meta: { usable, tagged: latestOf(usable, raw.latest), sorted: false },
    bytes,
  };
};

/** Bounded per-resolution metadata reader; releases all pared data on return. */
export const createMetadataReader = (
  connect: MetadataSource,
  matureBefore: number
): MetadataReader => {
  const fetched = new Map<string, Promise<ParedEntry>>();
  const accounted = new Set<string>();
  let retainedBytes = 0;

  const fetchOne = async (name: string): Promise<ParedEntry> => {
    const existing = fetched.get(name);
    if (existing !== undefined) {
      return await existing;
    }
    if (fetched.size >= dependencyMaxPackages) {
      throw packageErrors.create("package.quota", {
        limit: dependencyMaxPackages,
      });
    }
    const task = (async (): Promise<ParedEntry> =>
      pareMeta(
        await whenFree(async () => await connect.npmMetadata(name)),
        matureBefore
      ))();
    fetched.set(name, task);
    return await task;
  };

  const read = async (name: string): Promise<PackageMeta> => {
    const entry = await fetchOne(name);
    if (!accounted.has(name)) {
      if (retainedBytes + entry.bytes > resolveMetadataMaxBytes) {
        throw packageErrors.create("package.quota", {
          limit: resolveMetadataMaxBytes,
        });
      }
      accounted.add(name);
      retainedBytes += entry.bytes;
    }
    return entry.meta;
  };

  const prefetch = async (names: readonly string[]): Promise<void> => {
    const remaining = Math.max(0, dependencyMaxPackages - fetched.size);
    const toFetch = [...new Set(names)]
      .filter((name) => !fetched.has(name))
      .slice(0, remaining);
    let projected = retainedBytes;
    for (let at = 0; at < toFetch.length; at += metadataConcurrency) {
      // oxlint-disable-next-line no-await-in-loop -- bounded concurrency, stop on error or budget
      const settled = await Promise.allSettled(
        toFetch.slice(at, at + metadataConcurrency).map(fetchOne)
      );
      let stop = false;
      for (const res of settled) {
        if (res.status === "rejected") {
          stop = true;
          break;
        }
        projected += res.value.bytes;
        if (projected > resolveMetadataMaxBytes) {
          stop = true;
          break;
        }
      }
      if (stop) {
        break;
      }
    }
  };

  return { read, prefetch };
};
