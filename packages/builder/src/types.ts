/**
 * The types of a lock's packages, for the type check of the App code that
 * imports them: each package the App's own packages and their
 * DefinitelyTyped types reach, its package.json and its declaration
 * files, read from the store (store.ts), written as one object, their
 * files back to back, beside their list (`packageTypesSchema`) and the
 * object's size and SHA-256 (`packageTypesHeadSchema`), which core keeps
 * and hands its checks. The kit's types for React and React DOM stand in
 * for any copy a package has (`kitTyped`).
 *
 * An entry is typed loosely (`loose`) where its package has no types
 * among the App's approved packages: never a refusal. A types-only
 * version that can't be fetched has no types here. Where their files
 * together are past what one check holds (`checkTypesBytes`), or their
 * list past what their head names (`checkTypesListBytes`), none is
 * written, and every entry with types is typed loosely instead, said as
 * too large (`tooLarge`): the same as a check past its memory with them
 * (core's pages.ts `loosely`).
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { open, readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import {
  checkTypesBytes,
  checkTypesListBytes,
  definitelyTyped,
  entryPackage,
  kitTyped,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  LockedPackage,
  PackageTypesHead,
  PackageTypesLock,
} from "@grasp-os/shared/packages";

import { isDeclaration } from "./store.ts";
import type { Store } from "./store.ts";
import { jsonOf } from "./view.ts";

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
 * A version's package.json, as compact JSON: none, or one that isn't
 * JSON, as an empty one, the same every time; a package is never refused
 * for its types.
 */
const manifestOf = async (file: string): Promise<string> => {
  if (!existsSync(file)) {
    return "{}";
  }
  // Read as the resolver reads it (view.ts), a byte order mark before it.
  const parsed = jsonOf(await readFile(file, "utf-8"));
  return parsed === undefined ? "{}" : JSON.stringify(parsed);
};

/**
 * Whether the files of `keys` (each package's declarations, and its
 * package.json as `manifestOf` writes it) would be past what one check
 * holds, their bytes (`checkTypesBytes`) or their list in the head
 * (`checkTypesListBytes`): counted as they are listed, stopping at the
 * first past either, nothing read but their sizes.
 */
const pastOneCheck = async (
  keys: readonly string[],
  declared: ReadonlyMap<string, { dir: string; files: string[] }>
): Promise<boolean> => {
  let bytes = 0;
  let listBytes = 0;
  const count = (named: string, size: number): boolean => {
    bytes += size;
    // `["<named>",<size>],` as the head's JSON lists it.
    listBytes += JSON.stringify([named, size]).length + 1;
    return bytes > checkTypesBytes || listBytes > checkTypesListBytes;
  };
  for (const key of keys) {
    const each = declared.get(key);
    if (each !== undefined) {
      const manifest = encoder.encode(
        // oxlint-disable-next-line no-await-in-loop -- one package after another
        await manifestOf(path.join(each.dir, "package.json"))
      );
      if (count(`${key}/package.json`, manifest.byteLength)) {
        return true;
      }
      for (const declaration of each.files) {
        // oxlint-disable-next-line no-await-in-loop -- one file after another
        const { size } = await stat(path.join(each.dir, declaration));
        if (count(`${key}/${declaration}`, size)) {
          return true;
        }
      }
    }
  }
  return false;
};

/**
 * The types of `lock` and its types-only part `types`, their object
 * written to `file` one part at a time, never held whole: its head.
 */
export const packageTypes = async (
  store: Store,
  lock: GraspLock,
  types: PackageTypesLock,
  file: string
): Promise<PackageTypesHead> => {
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
  const handed = new Set(names.flatMap((name) => reachedOf(name)));
  const declared = new Map<string, { dir: string; files: string[] }>();
  for (const key of handed) {
    const locked = packages[key];
    if (locked !== undefined) {
      const dir = store.filesOf(locked);
      // oxlint-disable-next-line no-await-in-loop -- one package after another
      declared.set(key, { dir, files: await declarationsIn(dir) });
    }
  }
  const declares = (key: string): boolean =>
    (declared.get(key)?.files ?? []).length > 0;
  const typed = (name: string): boolean =>
    rootsOf(name).some(([root, version]) => declares(`${root}@${version}`)) &&
    reached(packages, rootsOf(name)).every((key) => stored.has(key));
  const entries = lock.entries.filter(
    (entry) => !kitTyped(entryPackage(entry))
  );
  const loose = entries.filter((entry) => !typed(entryPackage(entry)));
  const keys = [...declared.keys()].toSorted(byCode);
  // What they would come to, measured before a byte is written: past what
  // one check holds, none is.
  if (await pastOneCheck(keys, declared)) {
    // Their object, of no files.
    const none = await open(file, "w");
    await none.close();
    return {
      size: 0,
      sha256: createHash("sha256").digest("hex"),
      list: {
        entries,
        direct: {},
        edges: {},
        loose,
        tooLarge: entries.filter((entry) => !loose.includes(entry)),
        files: [],
      },
    };
  }
  const listed: [string, number][] = [];
  const hash = createHash("sha256");
  let size = 0;
  const out = await open(file, "w");
  try {
    const written = async (bytes: Uint8Array): Promise<number> => {
      hash.update(bytes);
      size += bytes.byteLength;
      await out.write(bytes);
      return bytes.byteLength;
    };
    for (const key of keys) {
      const each = declared.get(key);
      if (each !== undefined) {
        listed.push([
          `${key}/package.json`,
          // oxlint-disable-next-line no-await-in-loop -- one file after another
          await written(
            encoder.encode(
              // oxlint-disable-next-line no-await-in-loop -- as above
              await manifestOf(path.join(each.dir, "package.json"))
            )
          ),
        ]);
        for (const declaration of each.files) {
          listed.push([
            `${key}/${declaration}`,
            // oxlint-disable-next-line no-await-in-loop -- as above
            await written(
              // oxlint-disable-next-line no-await-in-loop -- as above
              new Uint8Array(await readFile(path.join(each.dir, declaration)))
            ),
          ]);
        }
      }
    }
  } finally {
    await out.close();
  }
  return {
    size,
    sha256: hash.digest("hex"),
    list: {
      entries,
      direct: Object.fromEntries(names.flatMap((name) => rootsOf(name))),
      edges: Object.fromEntries(
        [...handed].map((key) => [key, packages[key]?.dependencies ?? {}])
      ),
      loose,
      files: listed,
    },
  };
};
