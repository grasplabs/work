/**
 * The types of a lock's packages, for the type check of the App code that
 * imports them, as the isolate builder gathered them
 * (packages/compiler/src/packages/types.ts): each package the App's own
 * packages and their DefinitelyTyped types reach, its package.json and its
 * declaration files, read from the store (store.ts), written as one
 * object, their list and then their files. The kit's types for React and
 * React DOM stand in for any copy a package has (`kitTyped`).
 *
 * A JSON file an entry names (`pkg/data.json`) is handed with its
 * package's types where the package is typed and the file is no larger
 * than `packageLimits.checkJsonBytes`, so the check types it as
 * TypeScript types a JSON module; otherwise its import is typed loosely
 * (the check's warning that its types don't cover it, or that the
 * package has none).
 *
 * An entry is typed loosely (`loose`) where its package has no types
 * among the App's approved packages, and the largest packages' entries are
 * left out (`tooLarge`) while the types together are more than one check
 * is handed (`packageLimits.checkTypesBytes`): never a refusal. A
 * types-only version that can't be fetched has no types here.
 */
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import {
  definitelyTyped,
  entryPackage,
  kitTyped,
  megabytes,
  packageLimits,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  LockedPackage,
  PackageTypesLock,
} from "@grasp-os/shared/packages";

import { isDeclaration, StoreError } from "./store.ts";
import type { Store } from "./store.ts";

const encoder = new TextEncoder();

/** By code unit, never a locale's collation: the same order everywhere. */
const byCode = (a: string, b: string): number => Number(a > b) - Number(a < b);

/** The keys of the packages `roots` reach among `packages`, the kit's types for React aside. */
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
  return [...seen].toSorted(byCode);
};

/** Every declaration file under `dir`, by its path inside it, sorted. */
const declarationsIn = async (dir: string, inner = ""): Promise<string[]> => {
  const found: string[] = [];
  for (const entry of await readdir(path.join(dir, inner), {
    withFileTypes: true,
  })) {
    const file = inner === "" ? entry.name : `${inner}/${entry.name}`;
    if (entry.isDirectory()) {
      // oxlint-disable-next-line no-await-in-loop -- one folder after another
      found.push(...(await declarationsIn(dir, file)));
    } else if (isDeclaration(file)) {
      found.push(file);
    }
  }
  return found.toSorted(byCode);
};

/**
 * Of the App's own packages (`names`), those whose types one check is
 * handed: all, or, while what they reach together is more than one check
 * is handed, all but the largest, one at a time, by what each reaches,
 * then by name.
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

/** The size of file `file` on disk, 0 where there is no file. */
const sizeOf = async (file: string): Promise<number> => {
  try {
    const info = await stat(file);
    return info.isFile() ? info.size : 0;
  } catch {
    return 0;
  }
};

/**
 * Of the JSON files `entries` name in package `name` (never its
 * package.json, which is handed anyway), by their path inside it, those
 * in `dir` that a check is handed (above).
 */
const jsonIn = async (
  dir: string,
  name: string,
  entries: readonly string[]
): Promise<string[]> => {
  const found: string[] = [];
  for (const entry of entries) {
    const file = entry.slice(name.length + 1);
    if (
      entryPackage(entry) === name &&
      entry.endsWith(".json") &&
      file !== "package.json"
    ) {
      // oxlint-disable-next-line no-await-in-loop -- one file after another
      const size = await sizeOf(path.join(dir, file));
      if (size > 0 && size <= packageLimits.checkJsonBytes) {
        found.push(file);
      }
    }
  }
  return found;
};

/**
 * A version's package.json, as compact JSON: none, or one that isn't
 * JSON, as an empty one, the same every time; a package is never refused
 * for its types.
 */
const manifestOf = async (file: string): Promise<string> => {
  if (!existsSync(file)) {
    return "{}";
  }
  try {
    return JSON.stringify(JSON.parse(await readFile(file, "utf-8")));
  } catch (error) {
    if (error instanceof SyntaxError) {
      return "{}";
    }
    throw error;
  }
};

/** The types of `lock` and its types-only part `types`, as one object (above). */
export const packageTypes = async (
  store: Store,
  lock: GraspLock,
  types: PackageTypesLock,
  limit: number
): Promise<Uint8Array<ArrayBuffer>> => {
  const direct = { ...lock.direct, ...types.direct };
  const packages = { ...types.packages, ...lock.packages };
  // Each version the store holds: one a types-only part's couldn't be fetched counts as missing.
  const stored = new Set(
    Object.entries(packages).flatMap(([key, locked]) =>
      store.holds(locked) ? [key] : []
    )
  );
  const rootsOf = (name: string): [string, string][] =>
    [name, definitelyTyped(name)].flatMap((root): [string, string][] => {
      const version = direct[root];
      return version === undefined ? [] : [[root, version]];
    });
  const reachedOf = (name: string): string[] =>
    reached(packages, rootsOf(name)).filter((key) => stored.has(key));
  const names = Object.keys(lock.direct).filter((name) => !kitTyped(name));
  // Measured first, by the sizes the disk gives: which packages a check is
  // handed is decided before any file is read, and only those are read,
  // so this process never holds more than the answer.
  const declared = new Map<
    string,
    { dir: string; name: string; files: string[]; json: string[] }
  >();
  const sizes = new Map<string, number>();
  for (const key of new Set(names.flatMap((name) => reachedOf(name)))) {
    const locked = packages[key];
    if (locked === undefined) {
      continue;
    }
    const dir = store.filesOf(locked);
    // oxlint-disable-next-line no-await-in-loop -- one package after another
    const files = await declarationsIn(dir);
    // The JSON files the App imports of it, if it is one of the App's own.
    const json =
      direct[locked.name] === locked.version
        ? // oxlint-disable-next-line no-await-in-loop -- as above
          await jsonIn(dir, locked.name, lock.entries)
        : [];
    let size = 0;
    for (const file of ["package.json", ...files, ...json]) {
      // oxlint-disable-next-line no-await-in-loop -- as above
      size += await sizeOf(path.join(dir, file));
    }
    declared.set(key, { dir, name: locked.name, files, json });
    sizes.set(key, size);
  }
  const kept = fitting(names, reachedOf, sizes);
  const handed = new Set([...kept].flatMap((name) => reachedOf(name)));
  const declares = (key: string): boolean =>
    (declared.get(key)?.files ?? []).length > 0;
  const typed = (name: string): boolean =>
    rootsOf(name).some(([root, version]) => declares(`${root}@${version}`)) &&
    reached(packages, rootsOf(name)).every((key) => stored.has(key));
  const entries = lock.entries.filter(
    (entry) => !kitTyped(entryPackage(entry))
  );
  const tooLarge = entries.filter((entry) => !kept.has(entryPackage(entry)));
  const loose = entries.filter(
    (entry) => kept.has(entryPackage(entry)) && !typed(entryPackage(entry))
  );
  const listed: [string, number][] = [];
  const parts: Uint8Array[] = [];
  for (const key of [...declared.keys()].toSorted(byCode)) {
    const each = declared.get(key);
    if (handed.has(key) && each !== undefined) {
      const manifest = encoder.encode(
        // oxlint-disable-next-line no-await-in-loop -- one package after another
        await manifestOf(path.join(each.dir, "package.json"))
      );
      listed.push([`${key}/package.json`, manifest.byteLength]);
      parts.push(manifest);
      // A JSON file is typed from itself only where its package's other
      // entries are typed: a loose one's are declared as of no types.
      for (const file of [
        ...each.files,
        ...(typed(each.name) ? each.json : []),
      ]) {
        // oxlint-disable-next-line no-await-in-loop -- as above
        const bytes = new Uint8Array(await readFile(path.join(each.dir, file)));
        listed.push([`${key}/${file}`, bytes.byteLength]);
        parts.push(bytes);
      }
    }
  }
  const list = encoder.encode(
    JSON.stringify({
      entries,
      direct: Object.fromEntries([...kept].flatMap((name) => rootsOf(name))),
      edges: Object.fromEntries(
        [...handed].map((key) => [key, packages[key]?.dependencies ?? {}])
      ),
      loose,
      tooLarge,
      files: listed,
    })
  );
  const length = new Uint8Array(4);
  new DataView(length.buffer).setUint32(0, list.byteLength, true);
  const blob = new Uint8Array(Buffer.concat([length, list, ...parts]));
  if (blob.byteLength > limit) {
    throw new StoreError(
      `The App's packages' types are more than ${megabytes(limit)}, more than a check is handed.`,
      "refused"
    );
  }
  return blob;
};
