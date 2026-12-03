/**
 * The builder's packages on disk, read by Rolldown's own resolver, written
 * only by the store's process (child.ts, `store`), as the store's user.
 *
 * - `files/<name>/<version>/<sha512>/package/`: each version unpacked once,
 *   keyed by its name, version and integrity, fetched from `packagesUrl`
 *   by the npm registry's tarball path and checked against the lock's
 *   integrity before a byte of it is unpacked. Public package files, never
 *   written again.
 * - `locks/<lock hash>/tree/`: one lock laid out as pnpm lays out a
 *   project, `<name@version>/node_modules/<name>` holding the version's
 *   files (hard links to `files/`) with its own lock edges beside it as
 *   links, and `app/node_modules/` the App's own packages. A bare import
 *   then reaches only what the importing version depends on in the lock,
 *   by plain resolution, as there is no `node_modules` above the store.
 *   Per lock, not per version, as the same version can have other
 *   dependencies in another App's lock.
 *
 * Each is made in a folder of its own under `work/`, a `complete` marker
 * written last, then renamed into place: a folder without its marker
 * (from a process stopped half-way) is made again, never trusted.
 */
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import {
  chmod,
  link,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rename,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import path from "node:path";

import {
  graspLockHash,
  megabytes,
  npmTarballPath,
} from "@grasp-os/shared/packages";
import type { GraspLock, LockedPackage } from "@grasp-os/shared/packages";
import { createTarDecoder } from "modern-tar";

/**
 * Why a package can't be used: `refused`, the same every time (a tarball
 * that doesn't match the lock, can't be decoded or passes a limit), or
 * `unavailable`, which may pass (the registry or the disk, now).
 */
export class StoreError extends Error {
  override name = "StoreError";
  readonly kind: "refused" | "unavailable";

  constructor(message: string, kind: "refused" | "unavailable") {
    super(message);
    this.kind = kind;
  }
}

/** A refusal of the store's, the same every time. */
const refusal = (message: string): StoreError =>
  new StoreError(message, "refused");

/** What the store holds a version to. */
export interface StoreLimits {
  tarballBytes: number;
  unpackedBytes: number;
  unpackedFiles: number;
  fetchesAtOnce: number;
}

/** A version's folder in a lock's layout: a scope's `/` as `+`. */
export const versionFolder = (name: string, version: string): string =>
  `${name.replace("/", "+")}@${version}`;

/** The SHA-512 of `integrity` (an SRI string, `sha512-<base64>` among others), in base64. */
export const sha512Of = (integrity: string): string | undefined =>
  integrity
    .split(/\s+/u)
    .find((part) => part.startsWith("sha512-"))
    ?.slice("sha512-".length);

/**
 * `path` inside a package, its `..` and `.` resolved, or undefined where it
 * would leave the package or reach into a nested `node_modules`, which a
 * package's own files never are.
 */
const withinPackage = (inner: string): string | undefined => {
  if (inner.startsWith("/") || inner.includes("\\")) {
    return undefined;
  }
  const segments: string[] = [];
  for (const segment of inner.split("/")) {
    if (segment === "..") {
      if (segments.pop() === undefined) {
        return undefined;
      }
    } else if (segment !== "." && segment !== "") {
      segments.push(segment);
    }
  }
  return segments.includes("node_modules") ? undefined : segments.join("/");
};

/** `response`'s body, refused past `limit` bytes as it comes. */
const bodyOf = async (
  response: Response,
  limit: number,
  who: string
): Promise<Uint8Array> => {
  const tooLarge = (): StoreError =>
    refusal(
      `${who}'s tarball is more than ${megabytes(limit)}, more than a package may be.`
    );
  if (Number(response.headers.get("content-length") ?? 0) > limit) {
    await response.body?.cancel();
    throw tooLarge();
  }
  const parts: Uint8Array[] = [];
  let size = 0;
  for await (const part of response.body ?? []) {
    size += part.byteLength;
    if (size > limit) {
      throw tooLarge();
    }
    parts.push(part);
  }
  return Buffer.concat(parts);
};

/** Whether `error` is the system's (a full disk, too many open files, a missing folder): never the package's fault. */
export const isSystemError = (error: unknown): boolean => {
  const code: unknown =
    typeof error === "object" && error !== null
      ? Reflect.get(error, "code")
      : undefined;
  return typeof code === "string" && /^E[A-Z]+$/u.test(code);
};

/** How many folders deep a package's file may be: no real one comes near. */
const packageDepth = 32;

/**
 * Each plain file of a gzipped npm tarball, `package/` taken off, written
 * under `into` as it streams, a chunk at a time: refused past the bytes a
 * version may unpack to, or past its entries (each of the tarball's, and
 * each folder made for one), counted as they come, so a small tarball of
 * a huge file, of many files or of files in many folders stops early, as
 * does a file deeper than `packageDepth`. Links, devices, other non-files
 * and paths that would leave the package are read past.
 */
const unpack = async (
  tarball: Uint8Array,
  into: string,
  who: string,
  limits: StoreLimits
): Promise<void> => {
  let bytes = 0;
  let entries = 0;
  const folders = new Set<string>();
  const counted = (): void => {
    entries += 1;
    if (entries > limits.unpackedFiles) {
      throw refusal(
        `${who} has more than ${limits.unpackedFiles} files and folders, more than a package may have.`
      );
    }
  };
  const count = (size: number): void => {
    bytes += size;
    if (bytes > limits.unpackedBytes) {
      throw refusal(
        `${who} unpacks to more than ${megabytes(limits.unpackedBytes)}, more than a package may be.`
      );
    }
  };
  let read: AsyncIterable<{
    header: { name: string; type?: string };
    body: ReadableStream<Uint8Array>;
  }>;
  try {
    read = new Blob([new Uint8Array(tarball)])
      .stream()
      .pipeThrough(new DecompressionStream("gzip"))
      .pipeThrough(createTarDecoder({ strict: true }));
  } catch {
    throw refusal(`${who}'s tarball can't be read.`);
  }
  try {
    for await (const { header, body } of read) {
      counted();
      const inner = withinPackage(
        header.name.split("/").filter(Boolean).slice(1).join("/")
      );
      const plain =
        (header.type ?? "file") === "file" &&
        inner !== undefined &&
        inner !== "";
      if (!plain) {
        for await (const part of body) {
          count(part.byteLength);
        }
        continue;
      }
      const segments = inner.split("/");
      if (segments.length - 1 > packageDepth) {
        throw refusal(
          `${who} has a file more than ${packageDepth} folders deep, deeper than a package's.`
        );
      }
      for (let depth = 1; depth < segments.length; depth += 1) {
        const folder = segments.slice(0, depth).join("/");
        if (!folders.has(folder)) {
          folders.add(folder);
          counted();
        }
      }
      const file = path.join(into, inner);
      await mkdir(path.dirname(file), { recursive: true });
      const handle = await open(file, "wx");
      try {
        for await (const part of body) {
          count(part.byteLength);
          await handle.write(part);
        }
      } finally {
        await handle.close();
      }
    }
  } catch (error) {
    if (error instanceof StoreError || isSystemError(error)) {
      throw error;
    }
    throw refusal(`${who}'s tarball can't be read.`);
  }
};

/** `from`'s files, hard-linked under `to`, its folders made. */
const linkedTree = async (from: string, to: string): Promise<void> => {
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    // oxlint-disable-next-line no-await-in-loop -- one entry after another
    await (entry.isDirectory()
      ? linkedTree(source, target)
      : link(source, target));
  }
};

/**
 * `work` on each of `items`, at most `atOnce` at a time; on the first
 * failure the others stop (`signal`) and are waited for, so nothing goes
 * on once the answer is given, and it is thrown.
 */
const eachAtMost = async <T>(
  items: readonly T[],
  atOnce: number,
  work: (item: T, signal: AbortSignal) => Promise<void>
): Promise<void> => {
  const left = [...items].toReversed();
  const stop = new AbortController();
  const failures: unknown[] = [];
  const lane = async (): Promise<void> => {
    for (
      let item = left.pop();
      item !== undefined && !stop.signal.aborted;
      item = left.pop()
    ) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- each lane one at a time
        await work(item, stop.signal);
      } catch (error) {
        failures.push(error);
        stop.abort();
      }
    }
  };
  await Promise.all(Array.from({ length: atOnce }, lane));
  const [first] = failures;
  if (failures.length > 0) {
    throw first;
  }
};

/** The store at `root`, fetching from `packagesUrl`, held to `limits`. */
export const storeAt = (
  root: string,
  packagesUrl: string,
  limits: StoreLimits
) => {
  const files = path.join(root, "files");
  const locks = path.join(root, "locks");
  const work = path.join(root, "work");
  /** Where version `locked` is kept, by its name, version and integrity. */
  const keptAt = (locked: LockedPackage): string =>
    path.join(
      files,
      locked.name.replace("/", "+"),
      locked.version,
      Buffer.from(sha512Of(locked.integrity) ?? "", "base64")
        .toString("hex")
        .slice(0, 64)
    );
  /** `made` into a fresh folder under `work/`, marked complete last, then renamed to `at`; nothing if `at` is complete. */
  const madeAt = async (
    at: string,
    make: (into: string) => Promise<void>
  ): Promise<void> => {
    if (existsSync(path.join(at, "complete"))) {
      return;
    }
    await mkdir(work, { recursive: true });
    const making = await mkdtemp(path.join(work, "making-"));
    try {
      await make(making);
      // Readable by the build's user, which only reads the store: a
      // temporary folder is made for its owner alone.
      await chmod(making, 0o755);
      await writeFile(path.join(making, "complete"), "");
      await rm(at, { recursive: true, force: true });
      await mkdir(path.dirname(at), { recursive: true });
      await rename(making, at);
    } finally {
      await rm(making, { recursive: true, force: true });
    }
  };
  /** Version `locked` fetched, checked and unpacked, unless it is already. */
  const fetched = async (
    locked: LockedPackage,
    signal?: AbortSignal
  ): Promise<void> => {
    const who = `${locked.name}@${locked.version}`;
    const sha512 = sha512Of(locked.integrity);
    if (sha512 === undefined) {
      throw refusal(`${who} has no SHA-512 integrity in the lock.`);
    }
    await madeAt(keptAt(locked), async (into) => {
      let response: Response;
      try {
        response = await fetch(
          new URL(npmTarballPath(locked.name, locked.version), packagesUrl),
          {
            headers: { "x-integrity": `sha512-${sha512}` },
            redirect: "error",
            signal,
          }
        );
      } catch {
        throw new StoreError(`${who} can't be fetched now.`, "unavailable");
      }
      if (!response.ok) {
        await response.body?.cancel();
        throw response.status === 404 || response.status === 422
          ? refusal(`${who} isn't where packages are fetched from.`)
          : new StoreError(`${who} can't be fetched now.`, "unavailable");
      }
      const tarball = await bodyOf(response, limits.tarballBytes, who);
      if (createHash("sha512").update(tarball).digest("base64") !== sha512) {
        throw refusal(
          `${who}'s tarball doesn't match the integrity in the lock.`
        );
      }
      await unpack(tarball, path.join(into, "package"), who, limits);
    });
  };
  /**
   * Each of `lock`'s versions fetched, each integrity once; one of
   * `optional` (a types-only version) that is refused is left out rather
   * than failing them all.
   */
  const fetchedAll = async (
    lock: GraspLock,
    optional: ReadonlySet<string> = new Set()
  ): Promise<void> => {
    for (const [key, locked] of Object.entries(lock.packages)) {
      if (key !== `${locked.name}@${locked.version}`) {
        throw refusal(
          `The lock lists ${key} as ${locked.name}@${locked.version}.`
        );
      }
    }
    const byKept = new Map(
      Object.values(lock.packages).map((each) => [keptAt(each), each])
    );
    await eachAtMost(
      [...byKept.values()],
      limits.fetchesAtOnce,
      async (locked, signal) => {
        try {
          await fetched(locked, signal);
        } catch (error) {
          const key = `${locked.name}@${locked.version}`;
          if (
            !optional.has(key) ||
            !(error instanceof StoreError) ||
            error.kind !== "refused"
          ) {
            throw error;
          }
        }
      }
    );
  };
  return {
    /** Where version `locked`'s files are, once fetched. */
    filesOf: (locked: LockedPackage): string =>
      path.join(keptAt(locked), "package"),
    /** Whether version `locked` is fetched whole. */
    holds: (locked: LockedPackage): boolean =>
      existsSync(path.join(keptAt(locked), "complete")),
    fetchedAll,
    /**
     * `lock` laid out (above), each of its versions fetched first, each
     * integrity once; where the App's own packages are, for its entries to
     * resolve from.
     */
    laidOut: async (lock: GraspLock): Promise<string> => {
      await fetchedAll(lock);
      const at = path.join(locks, await graspLockHash(lock));
      const tree = path.join(at, "tree");
      const versions = Object.values(lock.packages).toSorted((a, b) =>
        `${a.name}@${a.version}` < `${b.name}@${b.version}` ? -1 : 1
      );
      await madeAt(at, async (making) => {
        const into = path.join(making, "tree");
        /** Links `name` in `modules` to version `version`'s folder of this layout. */
        const edge = async (
          modules: string,
          name: string,
          version: string
        ): Promise<void> => {
          const target = path.join(
            into,
            versionFolder(name, version),
            "node_modules",
            name
          );
          const from = path.join(modules, name);
          await mkdir(path.dirname(from), { recursive: true });
          await symlink(path.relative(path.dirname(from), target), from, "dir");
        };
        for (const locked of versions) {
          const modules = path.join(
            into,
            versionFolder(locked.name, locked.version),
            "node_modules"
          );
          // oxlint-disable-next-line no-await-in-loop -- one version after another
          await linkedTree(
            path.join(keptAt(locked), "package"),
            path.join(modules, locked.name)
          );
          for (const [name, version] of Object.entries(locked.dependencies)) {
            // A package depending on its own name reaches itself.
            if (name !== locked.name) {
              // oxlint-disable-next-line no-await-in-loop -- as above
              await edge(modules, name, version);
            }
          }
        }
        await mkdir(path.join(into, "app", "node_modules"), {
          recursive: true,
        });
        for (const [name, version] of Object.entries(lock.direct)) {
          // oxlint-disable-next-line no-await-in-loop -- as above
          await edge(path.join(into, "app", "node_modules"), name, version);
        }
      });
      return path.join(tree, "app");
    },
  };
};

export type Store = ReturnType<typeof storeAt>;
