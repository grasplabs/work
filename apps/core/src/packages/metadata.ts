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
// and deterministic retained-byte budget (counted strictly in `read()` order).

/** Most metadata reads in flight at once: a packument can be tens of MiB in connect. */
const metadataConcurrency = 2;
const emptyMap: Record<string, string> = {};
const emptyArr: readonly string[] = [];

// Calibrated against measured V8 retained heap across the 545 real packuments
// and synthetic stress shapes: stays at or above actual heap on every shape
// while keeping real requests within ~1.09-1.30x of measured heap.
const releaseFixedBytes = 184;
const mapBaseBytes = 32;
const mapEntryBytes = 28;
const optionalPeerArrayBytes = 48;
const optionalPeerBytes = 32;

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

export interface MetadataReader {
  tagged: (name: string) => string | undefined;
  read: (name: string, wave?: readonly string[]) => Promise<PackageMeta>;
  drain: () => Promise<void>;
}

interface ParedEntry {
  meta: PackageMeta;
  bytes: number;
}

type FetchResult =
  | { ok: true; entry: ParedEntry }
  | { ok: false; error: unknown };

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
// entry pays its fixed slot/header cost plus its value string bytes.
const mapBytes = (map: Record<string, string>): number => {
  let bytes = 0;
  for (const key in map) {
    if (Object.hasOwn(map, key)) {
      bytes += mapEntryBytes + stringBytes(map[key] ?? "");
    }
  }
  return bytes > 0 ? mapBaseBytes + bytes : 0;
};

const pareMeta = (raw: NpmMetadata, matureBefore: number): ParedEntry => {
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
    const deps = mapBytes(v.dependencies);
    const opt = mapBytes(v.optionalDependencies);
    const peer = mapBytes(v.peerDependencies);
    bytes +=
      releaseFixedBytes +
      v.version.length +
      v.integrity.length +
      v.publishedAt.length +
      (v.license === null ? 0 : stringBytes(v.license)) +
      deps +
      opt +
      peer;
    if (v.optionalPeers.length > 0) {
      bytes += optionalPeerArrayBytes;
      for (const op of v.optionalPeers) {
        bytes += optionalPeerBytes + stringBytes(op);
      }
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
  const pending = new Map<string, Promise<FetchResult>>();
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
    // Wrap rejections into a result value so read-ahead never fires unhandled
    // if an earlier canonical read throws first.
    pending.set(
      name,
      (async (): Promise<FetchResult> => {
        try {
          const raw = await whenFree(
            async () => await connect.npmMetadata(name)
          );
          return { ok: true, entry: pareMeta(raw, matureBefore) };
        } catch (error) {
          return { ok: false, error };
        }
      })()
    );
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
    let result: FetchResult;
    try {
      result = await task;
    } finally {
      pending.delete(name);
    }
    if (!result.ok) {
      throw result.error;
    }
    if (retainedBytes + result.entry.bytes > resolveMetadataMaxBytes) {
      throw packageErrors.create("package.quota", {
        limit: resolveMetadataMaxBytes,
      });
    }
    retainedBytes += result.entry.bytes;
    cached.set(name, result.entry.meta);
    return result.entry.meta;
  };

  return {
    tagged: (name) => cached.get(name)?.tagged?.version,
    read,
    drain: async () => {
      await Promise.allSettled(pending.values());
    },
  };
};
