/**
 * The types of a lock's packages, for the type check of the App code
 * that imports them (core's pages.ts, the checker's type-check.ts): each
 * package the App's own packages reach through the lock and the graph's
 * pinned types-only part (`PackageTypesLock`), its declaration files as stored
 * (stored.ts) and its package.json, which TypeScript resolves them by,
 * read in the package builder's isolate as builds read packages, and
 * written back as one object, their list and then their files, which
 * core keeps whole beside its small head (size and SHA-256). The kit's types for
 * React and React DOM stand in for any copy a package has (`kitTyped`).
 *
 * An entry is typed loosely (`loose`), as a module of no declared types,
 * where its package has no types among the App's approved packages
 * (neither its own nor a DefinitelyTyped package of the types-only part
 * that stores some, whole: `typed`), and the largest packages' entries are
 * where the types together are more than one check is handed
 * (`packageLimits.checkTypesBytes`, `fitting`), every entry where their
 * indexes are more than a build holds (`packageLimits.buildIndexBytes`)
 * (`tooLarge`): never a refusal.
 */
import { chunkBytes } from "@grasp-os/shared/chunks";
import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import {
  definitelyTyped,
  entryPackage,
  kitTyped,
  packageLimits,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  LockedPackage,
  PackageTypesAnswer,
  PackageTypesLock,
  StoredPackage,
} from "@grasp-os/shared/packages";

import {
  CorruptError,
  storedFile,
  storedTypes,
  storedIndex,
  storedIndexBytes,
} from "./stored.ts";
import type { StoredFile, StoredRead } from "./stored.ts";

/** Says the blob's size and SHA-256, before its first piece. */
type BeginBlob = (blob: { size: number; sha256: string }) => Promise<unknown>;

/** Writes the blob's next piece, at most `chunkBytes`. */
type WriteChunk = (chunk: Uint8Array) => Promise<unknown>;

const encoder = new TextEncoder();

/** The keys of the packages `roots` (names and versions) reach among `packages`, the kit's types for React aside. */
const reached = (
  packages: Readonly<Record<string, LockedPackage>>,
  roots: readonly (readonly [string, string])[]
): string[] => {
  const seen = new Set<string>();
  const next = roots.map(
    ([name, version]) => [name, `${name}@${version}`] as const
  );
  for (let edge = next.pop(); edge !== undefined; edge = next.pop()) {
    const [name, key] = edge;
    if (!seen.has(key) && !kitTyped(name)) {
      seen.add(key);
      next.push(
        ...Object.entries(packages[key]?.dependencies ?? {}).map(
          ([dependency, version]) =>
            [dependency, `${dependency}@${version}`] as const
        )
      );
    }
  }
  return [...seen].toSorted();
};

/** `parts` as one blob, in order. */
const joined = (parts: readonly Uint8Array[]): Uint8Array => {
  const blob = new Uint8Array(
    parts.reduce((total, part) => total + part.byteLength, 0)
  );
  let at = 0;
  for (const part of parts) {
    blob.set(part, at);
    at += part.byteLength;
  }
  return blob;
};

/** What the type check takes of a stored package: its package.json, and where each declaration file is. */
interface Declared {
  manifest: Record<string, unknown>;
  types: StoredFile[];
}

/**
 * What the type check takes of each of `keys` (`stored`, read through
 * `read`: its index's package.json and its declarations' own index),
 * those that read back other than stored (`corrupt`), and what each
 * one's declaration files and package.json take (`sizes`); none once
 * the indexes together pass what a build holds
 * (`packageLimits.buildIndexBytes`, `overflow`).
 */
const indexesOf = async (
  keys: readonly string[],
  stored: Readonly<Record<string, StoredPackage>>,
  read: StoredRead
): Promise<{
  indexes: Map<string, Declared>;
  corrupt: string[];
  sizes: Map<string, number>;
  overflow: boolean;
}> => {
  const indexes = new Map<string, Declared>();
  const corrupt: string[] = [];
  const sizes = new Map<string, number>();
  let indexed = 0;
  for (const key of keys) {
    const at = stored[key];
    indexed += (at?.size ?? 0) + (at?.types?.size ?? 0);
    if (at === undefined || indexed > packageLimits.buildIndexBytes) {
      return { indexes: new Map(), corrupt, sizes, overflow: true };
    }
    try {
      // oxlint-disable-next-line no-await-in-loop -- one index at a time
      const deflated = await storedIndexBytes(read, key, at);
      const { manifest } = storedIndex(key, deflated, at.size);
      // oxlint-disable-next-line no-await-in-loop -- as above
      const types = await storedTypes(read, key, at);
      indexes.set(key, { manifest, types });
      sizes.set(
        key,
        encoder.encode(JSON.stringify(manifest)).byteLength +
          types.reduce((total, [, size]) => total + size, 0)
      );
    } catch (error) {
      if (!(error instanceof CorruptError)) {
        throw error;
      }
      corrupt.push(key);
    }
  }
  return { indexes, corrupt, sizes, overflow: false };
};

/**
 * The package.json and each declaration file of each of `indexes` among
 * `handed`, by `<name@version>/<path>`, read through `read`, in order;
 * or the packages one of whose files reads back other than stored
 * (`corrupt`), each stored again by core as for an index that does.
 */
const declarationFiles = async (
  indexes: ReadonlyMap<string, Declared>,
  handed: ReadonlySet<string>,
  read: StoredRead
): Promise<{
  files: [string, number][];
  parts: Uint8Array[];
  corrupt: string[];
}> => {
  const files: [string, number][] = [];
  const parts: Uint8Array[] = [];
  const corrupt: string[] = [];
  for (const [key, { manifest, types }] of indexes) {
    if (handed.has(key)) {
      const json = encoder.encode(JSON.stringify(manifest));
      files.push([`${key}/package.json`, json.byteLength]);
      parts.push(json);
      try {
        for (const file of types) {
          // oxlint-disable-next-line no-await-in-loop -- one file after another, in order
          const text = await storedFile(read, key, file);
          files.push([`${key}/${file[0]}`, text.byteLength]);
          parts.push(text);
        }
      } catch (error) {
        if (!(error instanceof CorruptError)) {
          throw error;
        }
        corrupt.push(key);
      }
    }
  }
  return { files, parts, corrupt };
};

/** By code unit, never a locale's collation: the same order everywhere. */
const byCode = (a: string, b: string): number => Number(a > b) - Number(a < b);

/**
 * Of the App's own packages (`names`), those whose types one check is
 * handed: all, or, while what they reach together (`reachedOf`, `sizes`)
 * is more than one check is handed (`packageLimits.checkTypesBytes`), all
 * but the largest, one at a time, by what each reaches, then by name.
 * Decided from the stored sizes before any check: the same every time.
 */
const fitting = (
  names: readonly string[],
  reachedOf: (name: string) => readonly string[],
  sizes: ReadonlyMap<string, number>
): Set<string> => {
  const bytesOf = (kept: Iterable<string>): number =>
    [...new Set([...kept].flatMap((name) => reachedOf(name)))].reduce(
      (total, key) => total + (sizes.get(key) ?? 0),
      0
    );
  const kept = new Set(names);
  const largestFirst = names.toSorted(
    (a, b) => bytesOf([b]) - bytesOf([a]) || byCode(a, b)
  );
  for (const name of largestFirst) {
    if (bytesOf(kept) <= packageLimits.checkTypesBytes) {
      break;
    }
    kept.delete(name);
  }
  return kept;
};

/**
 * The declaration files and package.json of every package `lock`'s own
 * packages and their types reach (`stored`, read through `read`), written
 * back as one blob (`begin`, then `write` a piece at a time), and how
 * they link and which entries are typed loosely (see above); or which
 * packages read back other than stored. A package of the types-only part
 * that isn't stored (`stored` lacks it) has no types here.
 */
export const packageTypesOf = async (
  lock: GraspLock,
  types: PackageTypesLock,
  stored: Readonly<Record<string, StoredPackage>>,
  read: StoredRead,
  begin: BeginBlob,
  write: WriteChunk
): Promise<PackageTypesAnswer> => {
  // The App's own packages, and the types DefinitelyTyped publishes for
  // any of them, which TypeScript looks for beside them
  // (`node_modules/@types`), never in the package itself.
  const direct = { ...lock.direct, ...types.direct };
  const packages = { ...types.packages, ...lock.packages };
  /** Package `name` of the App's and its DefinitelyTyped types, as the lock has them. */
  const rootsOf = (name: string): [string, string][] =>
    [name, definitelyTyped(name)].flatMap((root): [string, string][] => {
      const version = direct[root];
      return version === undefined ? [] : [[root, version]];
    });
  /** The stored packages package `name` and its types reach. */
  const reachedOf = (name: string): string[] =>
    reached(packages, rootsOf(name)).filter((key) =>
      Object.hasOwn(stored, key)
    );
  const names = Object.keys(lock.direct).filter((name) => !kitTyped(name));
  const { indexes, corrupt, sizes, overflow } = await indexesOf(
    [...new Set(names.flatMap((name) => reachedOf(name)))].toSorted(),
    stored,
    read
  );
  if (corrupt.length > 0) {
    const [first, ...rest] = corrupt;
    return { ok: false, corrupt: [first ?? "", ...rest] };
  }
  const kept = overflow ? new Set<string>() : fitting(names, reachedOf, sizes);
  const handed = new Set([...kept].flatMap((name) => reachedOf(name)));
  /** Whether `key` stores declaration files. */
  const declares = (key: string): boolean =>
    (indexes.get(key)?.types ?? []).length > 0;
  /**
   * Whether package `name` has types, whole: its own or DefinitelyTyped's
   * declare some, and nothing they reach was left out unstored (a
   * types-only package that couldn't be stored), which would leave them
   * partly unchecked without a word.
   */
  const typed = (name: string): boolean =>
    rootsOf(name).some(([root, version]) => declares(`${root}@${version}`)) &&
    reached(packages, rootsOf(name)).every((key) => Object.hasOwn(stored, key));
  const entries = lock.entries.filter(
    (entry) => !kitTyped(entryPackage(entry))
  );
  const tooLarge = entries.filter((entry) => !kept.has(entryPackage(entry)));
  const loose = entries.filter(
    (entry) => kept.has(entryPackage(entry)) && !typed(entryPackage(entry))
  );
  const {
    files,
    parts,
    corrupt: damaged,
  } = await declarationFiles(indexes, handed, read);
  if (damaged.length > 0) {
    const [first, ...rest] = damaged;
    return { ok: false, corrupt: [first ?? "", ...rest] };
  }
  // One object: the list, then the files it lists.
  const list = encoder.encode(
    JSON.stringify({
      entries,
      direct: Object.fromEntries([...kept].flatMap((name) => rootsOf(name))),
      edges: Object.fromEntries(
        [...handed].map((key) => [key, packages[key]?.dependencies ?? {}])
      ),
      loose,
      tooLarge,
      files,
    })
  );
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, list.byteLength, true);
  const blob = joined([length, list, ...parts]);
  const sha256 = await sha256HexOfBytes(blob);
  await begin({ size: blob.byteLength, sha256 });
  for (let at = 0; at < blob.byteLength; at += chunkBytes) {
    // oxlint-disable-next-line no-await-in-loop -- in order: core streams each piece after the last
    await write(blob.subarray(at, at + chunkBytes));
  }
  return { ok: true, size: blob.byteLength, sha256 };
};
