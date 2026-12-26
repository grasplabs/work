/**
 * The types of a lock's packages, for the type check of the App code that
 * imports them: each package the App's own packages and their
 * DefinitelyTyped types reach, its package.json and its declaration
 * files, read from the store (store.ts), as one object, their files
 * back to back, beside their list (`packageTypesSchema`) and the
 * object's size and SHA-256 (`packageTypesHeadSchema`), which core keeps
 * and hands its checks. The kit's types for React and React DOM stand in
 * for any copy a package has (`kitTyped`).
 *
 * A package is typed loosely (`loose`), every entry of it, where it has
 * no types among the App's approved packages: never a refusal. An npm
 * alias links its own name to its target (`lockedKey`), as the lock does. A types-only
 * version that can't be fetched has no types here. What one check holds
 * (`checkTypesBytes`), and what their head lists (`checkTypesListBytes`),
 * is filled smallest package first (`fitting`): a package whose types,
 * with what they reach, don't fit beside the smaller ones' has none of
 * its files read, and it is typed loosely, said as too large
 * (`tooLarge`), as a check past its memory with them is (core's
 * apps/versions/builds.ts `withLoosePackages`); every smaller package keeps its
 * types.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";

import {
  checkTypesBytes,
  checkTypesListBytes,
  definitelyTyped,
  kitTyped,
  lockedKey,
  lockedTarget,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  LockedPackage,
  PackageTypesHead,
  PackageTypesLock,
} from "@grasp-os/shared/packages";

import { parseJson } from "./json.ts";
import { isDeclaration } from "./store.ts";
import type { Store } from "./store.ts";

const encoder = new TextEncoder();

/** By code unit, never a locale's collation: the same order everywhere. */
const byCode = (a: string, b: string): number => Number(a > b) - Number(a < b);

/** The package an edge imported as `name` leads to (`lockedTarget`): its name, and its key. */
const leadsTo = (name: string, edge: string): readonly [string, string] =>
  [lockedTarget(name, edge).name, lockedKey(name, edge)] as const;

/** The keys of the packages `roots` (names and their edges) reach among `packages`, the kit's types for React aside. */
const reached = (
  packages: Readonly<Record<string, LockedPackage>>,
  roots: readonly (readonly [string, string])[]
): string[] => {
  const seen = new Set<string>();
  const next = roots.map(([name, edge]) => leadsTo(name, edge));
  for (let edge = next.pop(); edge !== undefined; edge = next.pop()) {
    const [name, key] = edge;
    if (!seen.has(key) && !kitTyped(name)) {
      seen.add(key);
      next.push(
        ...Object.entries(packages[key]?.dependencies ?? {}).map(
          ([dependency, locked]) => leadsTo(dependency, locked)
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
  const parsed = parseJson(await readFile(file, "utf-8"));
  return parsed === undefined ? "{}" : JSON.stringify(parsed);
};

/** What a version's types take of one check: their bytes, and their list's in the head. */
interface Weight {
  bytes: number;
  listBytes: number;
}

/**
 * What each of `keys`' files (each package's declarations, and its
 * package.json as `manifestOf` writes it) take of one check, by package:
 * their bytes, and their list's as the head's JSON lists them
 * (`["<named>",<size>],`); nothing read but their sizes.
 */
const weightsOf = async (
  keys: readonly string[],
  declared: ReadonlyMap<string, { dir: string; files: string[] }>
): Promise<Map<string, Weight>> => {
  const weights = new Map<string, Weight>();
  for (const key of keys) {
    const each = declared.get(key);
    if (each !== undefined) {
      const weight = { bytes: 0, listBytes: 0 };
      const count = (named: string, size: number): void => {
        weight.bytes += size;
        weight.listBytes +=
          encoder.encode(JSON.stringify([named, size])).byteLength + 1;
      };
      count(
        `${key}/package.json`,
        encoder.encode(
          // oxlint-disable-next-line no-await-in-loop -- one package after another
          await manifestOf(path.join(each.dir, "package.json"))
        ).byteLength
      );
      for (const declaration of each.files) {
        // oxlint-disable-next-line no-await-in-loop -- one file after another
        const { size } = await stat(path.join(each.dir, declaration));
        count(`${key}/${declaration}`, size);
      }
      weights.set(key, weight);
    }
  }
  return weights;
};

/**
 * Of `names` (the App's own packages), each with the versions its types
 * reach (`reachOf`), those whose types fit in one check (`checkTypesBytes`,
 * `checkTypesListBytes`), filled smallest first by what each takes
 * alone, a version several reach counted once; and the versions they
 * reach. A package that doesn't fit beside the smaller ones is left out,
 * and the next, smaller than what is left, may still fit.
 */
const fitting = (
  names: readonly string[],
  reachOf: (name: string) => readonly string[],
  weights: ReadonlyMap<string, Weight>
): { names: Set<string>; keys: Set<string> } => {
  const weightOf = (keys: Iterable<string>): Weight => {
    const sum = { bytes: 0, listBytes: 0 };
    for (const key of keys) {
      sum.bytes += weights.get(key)?.bytes ?? 0;
      sum.listBytes += weights.get(key)?.listBytes ?? 0;
    }
    return sum;
  };
  const alone = new Map(names.map((name) => [name, weightOf(reachOf(name))]));
  const order = names.toSorted((a, b) => {
    const [one, two] = [alone.get(a), alone.get(b)];
    return (
      (one?.bytes ?? 0) - (two?.bytes ?? 0) ||
      (one?.listBytes ?? 0) - (two?.listBytes ?? 0) ||
      byCode(a, b)
    );
  });
  const fit = { names: new Set<string>(), keys: new Set<string>() };
  const taken = { bytes: 0, listBytes: 0 };
  for (const name of order) {
    const added = weightOf(reachOf(name).filter((key) => !fit.keys.has(key)));
    if (
      taken.bytes + added.bytes <= checkTypesBytes &&
      taken.listBytes + added.listBytes <= checkTypesListBytes
    ) {
      taken.bytes += added.bytes;
      taken.listBytes += added.listBytes;
      fit.names.add(name);
      for (const key of reachOf(name)) {
        fit.keys.add(key);
      }
    }
  }
  return fit;
};

/**
 * The types of `lock` and its types-only part `types`: their head, and
 * their object as its files' bytes in turn (at most `checkTypesBytes`).
 */
export const collectTypes = async (
  store: Store,
  lock: GraspLock,
  types: PackageTypesLock
): Promise<{ head: PackageTypesHead; object: Uint8Array[] }> => {
  const direct = { ...lock.direct, ...types.direct };
  const packages = { ...types.packages, ...lock.packages };
  // Each version the store holds: one a types-only part's couldn't be fetched counts as missing.
  const stored = new Set(
    Object.entries(packages).flatMap(([key, locked]) =>
      store.has(locked) ? [key] : []
    )
  );
  // An alias of a package the kit types (`kitTyped`) is no root, as the
  // kit's own never is (`reached`).
  const rootsOf = (name: string): [string, string][] =>
    [name, definitelyTyped(name)].flatMap((root): [string, string][] => {
      const version = direct[root];
      return version === undefined || kitTyped(lockedTarget(root, version).name)
        ? []
        : [[root, version]];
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
    rootsOf(name).some(([root, edge]) => declares(lockedKey(root, edge))) &&
    reached(packages, rootsOf(name)).every((key) => stored.has(key));
  const loose = names.filter((name) => !typed(name));
  // What each typed package's types would take, measured by their sizes
  // before a file is read: only those that fit in one check are read. One
  // typed loosely takes nothing of the check.
  const fit = fitting(
    names.filter((name) => typed(name)),
    (name) => reachedOf(name).filter((key) => declared.has(key)),
    await weightsOf([...declared.keys()], declared)
  );
  const tooLarge = names.filter(
    (name) => !loose.includes(name) && !fit.names.has(name)
  );
  const keys = [...fit.keys].toSorted(byCode);
  const listed: [string, number][] = [];
  const object: Uint8Array[] = [];
  const hash = createHash("sha256");
  let size = 0;
  const add = (named: string, bytes: Uint8Array): void => {
    hash.update(bytes);
    size += bytes.byteLength;
    object.push(bytes);
    listed.push([named, bytes.byteLength]);
  };
  for (const key of keys) {
    const each = declared.get(key);
    if (each !== undefined) {
      add(
        `${key}/package.json`,
        // oxlint-disable-next-line no-await-in-loop -- one file after another
        encoder.encode(await manifestOf(path.join(each.dir, "package.json")))
      );
      for (const declaration of each.files) {
        add(
          `${key}/${declaration}`,
          // oxlint-disable-next-line no-await-in-loop -- as above
          new Uint8Array(await readFile(path.join(each.dir, declaration)))
        );
      }
    }
  }
  return {
    head: {
      size,
      sha256: hash.digest("hex"),
      list: {
        packages: names,
        direct: Object.fromEntries(
          names
            .filter((name) => fit.names.has(name))
            .flatMap((name) => rootsOf(name))
        ),
        edges: Object.fromEntries(
          keys.map((key) => [key, packages[key]?.dependencies ?? {}])
        ),
        loose,
        ...(tooLarge.length > 0 ? { tooLarge } : {}),
        files: listed,
      },
    },
    object,
  };
};
