import { dependencyMaxPackages } from "@grasp-os/shared/dependencies";
import {
  packageErrors,
  resolveMetadataMaxBytes,
} from "@grasp-os/shared/packages";
import type { NpmMetadata } from "@grasp-os/shared/packages";

import { whenFree } from "./malware.ts";
import { latestOf } from "./pick.ts";
import type { RangeMatcher } from "./pick.ts";

// Bounded registry metadata reading and paring for one resolution: enforces
// the 3-day maturity rule, SHA-512 integrity, read cap (checked before fetch),
// and deterministic retained-byte budget (counted strictly in `read()` order).

/**
 * Most metadata reads in flight at once, the names after the one read
 * read ahead. A packument is tens of MiB in the registry, but connect
 * pares it as it reads it, each read within a share of its 40 MiB budget
 * that grows to 4 MiB as the answer is read, and answers at most its
 * `metadataKeptBytes` (24 MiB as it counts, which V8 holds in about
 * half that): Next.js's, the largest measured, holds 7 MiB, most a few
 * KiB. Three at once are 12 MiB of that budget, so two resolutions at
 * once stay within it; and an answer read ahead is held here uncounted
 * until the walk reads it, when `resolveMetadataMaxBytes` counts it: at
 * most two beside that budget, about 14 MiB were both the size of
 * Next.js's.
 */
const metadataConcurrency = 3;
const emptyMap: Record<string, string> = {};
const emptyArr: readonly string[] = [];

// Calibrated against measured V8 retained heap across the 545 real packuments
// and synthetic stress shapes (unique keys, unique/repeated optional peers,
// no-deps, short values, UTF-16): stays >= 1.00x actual heap on every shape.
const releaseFixedBytes = 224;
const mapBaseBytes = 32;
const mapEntryBytes = 32;
const distinctKeyBytes = 112;
const optionalPeerArrayBytes = 48;
const optionalPeerSlotBytes = 12;

export interface ParedRelease {
  readonly version: string;
  readonly integrity: string;
  readonly publishedAt: string;
  readonly license: string | null;
  readonly deprecated: boolean;
  readonly typed: boolean;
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

export interface MetadataReader {
  tagged: (name: string) => string | undefined;
  read: (name: string, wave?: readonly string[]) => Promise<PackageMeta>;
  drain: () => Promise<void>;
}

export interface ParedEntry {
  readonly usable: readonly ParedRelease[];
  readonly latest: string | null;
  readonly bytes: number;
}

// V8 stores Latin-1 strings at 1 byte/char and non-Latin-1 strings at 2 bytes/char.
const stringBytes = (text: string): number => {
  for (let i = 0; i < text.length; i += 1) {
    if ((text.codePointAt(i) ?? 0) > 0xff) {
      return text.length * 2;
    }
  }
  return text.length;
};

// Property keys are internalized by V8 across versions of a packument, so each
// entry pays its slot plus value bytes, and each distinct key string pays once
// per package.
const mapBytes = (
  map: Record<string, string>,
  interned: Map<string, string>
): number => {
  let bytes = 0;
  for (const key in map) {
    if (Object.hasOwn(map, key)) {
      bytes += mapEntryBytes + stringBytes(map[key] ?? "");
      if (!interned.has(key)) {
        interned.set(key, key);
        bytes += distinctKeyBytes + stringBytes(key);
      }
    }
  }
  return bytes > 0 ? mapBaseBytes + bytes : 0;
};

/** Pares a packument to mature SHA-512 releases and estimates its retained V8 bytes. */
export const pareMeta = (
  raw: NpmMetadata,
  matureBefore: number
): ParedEntry => {
  const interned = new Map<string, string>();
  const usable: ParedRelease[] = [];
  let bytes = stringBytes(raw.name);
  for (const v of raw.versions) {
    if (
      v.integrity === null ||
      v.publishedAt === null ||
      Date.parse(v.publishedAt) > matureBefore
    ) {
      continue;
    }
    const deps = mapBytes(v.dependencies, interned);
    const opt = mapBytes(v.optionalDependencies, interned);
    const peer = mapBytes(v.peerDependencies, interned);
    bytes +=
      releaseFixedBytes +
      v.version.length +
      v.integrity.length +
      v.publishedAt.length +
      (v.license === null ? 0 : stringBytes(v.license)) +
      deps +
      opt +
      peer;
    let optionalPeers: readonly string[] = emptyArr;
    if (v.optionalPeers.length > 0) {
      bytes += optionalPeerArrayBytes;
      const peers: string[] = [];
      for (const op of v.optionalPeers) {
        bytes += optionalPeerSlotBytes;
        const existing = interned.get(op);
        if (existing === undefined) {
          interned.set(op, op);
          bytes += distinctKeyBytes + stringBytes(op);
          peers.push(op);
        } else {
          peers.push(existing);
        }
      }
      optionalPeers = peers;
    }
    usable.push({
      version: v.version,
      integrity: v.integrity,
      publishedAt: v.publishedAt,
      license: v.license,
      deprecated: v.deprecated,
      typed: v.typed,
      dependencies: deps === 0 ? emptyMap : v.dependencies,
      optionalDependencies: opt === 0 ? emptyMap : v.optionalDependencies,
      peerDependencies: peer === 0 ? emptyMap : v.peerDependencies,
      optionalPeers,
    });
  }
  return { usable, latest: raw.latest, bytes };
};

/** Bounded per-resolution metadata reader; releases all pared data on return. */
export const createMetadataReader = (
  connect: MetadataSource,
  matureBefore: number,
  matcher?: RangeMatcher
): MetadataReader => {
  const cached = new Map<string, PackageMeta>();
  const pending = new Map<string, Promise<ParedEntry>>();
  let reads = 0;
  let retainedBytes = 0;

  const startFetch = (name: string): void => {
    if (cached.has(name) || pending.has(name)) {
      return;
    }
    if (reads >= dependencyMaxPackages) {
      throw packageErrors.create("package.quota", {
        limit: dependencyMaxPackages,
      });
    }
    reads += 1;
    const task = (async (): Promise<ParedEntry> => {
      const raw = await whenFree(async () => await connect.npmMetadata(name));
      return pareMeta(raw, matureBefore);
    })();
    // Attach a handler so read-ahead rejections never fire unhandled before
    // `read()` awaits `task` or `drain()` settles it.
    // oxlint-disable-next-line promise/prefer-await-to-then -- mark read-ahead promise handled while preserving its rejection for `read()`
    void task.catch(() => null);
    pending.set(name, task);
  };

  const read = async (
    name: string,
    wave: readonly string[] = []
  ): Promise<PackageMeta> => {
    const existing = cached.get(name);
    if (existing !== undefined) {
      return existing;
    }
    startFetch(name);
    const task = pending.get(name);
    if (task === undefined) {
      throw new Error(`Missing pending metadata fetch for ${name}`);
    }
    // Keep up to `metadataConcurrency` fetches in flight without charging bytes
    // until each name is consumed in canonical `read()` order.
    const start = wave.indexOf(name);
    if (start !== -1) {
      for (const next of wave.slice(start + 1)) {
        if (
          pending.size >= metadataConcurrency ||
          reads >= dependencyMaxPackages
        ) {
          break;
        }
        startFetch(next);
      }
    }
    let entry: ParedEntry;
    try {
      entry = await task;
    } finally {
      pending.delete(name);
    }
    if (retainedBytes + entry.bytes > resolveMetadataMaxBytes) {
      throw packageErrors.create("package.quota", {
        limit: resolveMetadataMaxBytes,
      });
    }
    const meta: PackageMeta = {
      usable: entry.usable,
      tagged: latestOf(entry.usable, entry.latest, matcher),
    };
    retainedBytes += entry.bytes;
    cached.set(name, meta);
    return meta;
  };

  return {
    tagged: (name) => cached.get(name)?.tagged?.version,
    read,
    drain: async () => {
      await Promise.allSettled(pending.values());
    },
  };
};
