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
 *
 * No package is held to a size, a file count or a depth: any real package
 * unpacks. What bounds a build is the disk itself (`DiskFloor`): it stops
 * once the store's disk has fewer free bytes or inodes than the floor the
 * server sets for its turn, checked as each tarball downloads and before
 * each entry is written, so a tarball of millions of files or folders
 * ends there, as does one that would fill the disk.
 */
import { createHash } from "node:crypto";
import { existsSync, openAsBlob, statfsSync } from "node:fs";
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

import { graspLockHash, npmTarballPath } from "@grasp-os/shared/packages";
import type { GraspLock, LockedPackage } from "@grasp-os/shared/packages";
import { createTarDecoder } from "modern-tar";

/**
 * Why a package can't be used: `refused`, the same every time (a tarball
 * that doesn't match the lock or can't be decoded), `full`, the disk
 * reached its floor for this build (the server tells whether that is the
 * lock's size or what the disk already held), or `unavailable`, which may
 * pass (the registry or the disk, now).
 */
export class StoreError extends Error {
  override name = "StoreError";
  readonly kind: "refused" | "full" | "unavailable";

  constructor(message: string, kind: "refused" | "full" | "unavailable") {
    super(message);
    this.kind = kind;
  }
}

/** A refusal of the store's, the same every time. */
const refusal = (message: string): StoreError =>
  new StoreError(message, "refused");

/** The free bytes and inodes below which the store stops writing, for this build. */
export interface DiskFloor {
  bytes: number;
  inodes: number;
}

/** How the store works for one build. */
export interface StoreLimits extends DiskFloor {
  fetchesAtOnce: number;
}

/** The disk under `at` past `floor`: a `full` error, else nothing. */
const checkRoom = (at: string, floor: DiskFloor): void => {
  const disk = statfsSync(at);
  if (disk.bavail * disk.bsize < floor.bytes || disk.ffree < floor.inodes) {
    throw new StoreError("The builder's disk is full for this build.", "full");
  }
};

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

/**
 * `response`'s body written to `file` as it comes, its SHA-512 (base64)
 * taken on the way: never held whole, the disk checked every MiB.
 */
const downloaded = async (
  response: Response,
  file: string,
  room: () => void
): Promise<string> => {
  const hash = createHash("sha512");
  const handle = await open(file, "wx");
  let sinceCheck = 0;
  try {
    for await (const part of response.body ?? []) {
      sinceCheck += part.byteLength;
      if (sinceCheck >= 1024 * 1024) {
        sinceCheck = 0;
        room();
      }
      hash.update(part);
      await handle.write(part);
    }
  } finally {
    await handle.close();
  }
  return hash.digest("base64");
};

/** Whether `error` is the system's (a full disk, too many open files, a missing folder): never the package's fault. */
export const isSystemError = (error: unknown): boolean => {
  const code: unknown =
    typeof error === "object" && error !== null
      ? Reflect.get(error, "code")
      : undefined;
  return typeof code === "string" && /^E[A-Z]+$/u.test(code);
};

/** An error's system code, if it has one. */
const codeOf = (error: unknown): unknown =>
  typeof error === "object" && error !== null
    ? Reflect.get(error, "code")
    : undefined;

/**
 * Each plain file of the gzipped npm tarball at `tarball`, `package/`
 * taken off, written under `into` as it streams, a chunk at a time, the
 * disk checked before each entry and every MiB written (`room`). Links,
 * devices, other non-files and paths that would leave the package are
 * read past; a path longer than the file system holds is refused.
 */
const unpack = async (
  tarball: string,
  into: string,
  who: string,
  room: () => void
): Promise<void> => {
  let read: AsyncIterable<{
    header: { name: string; type?: string };
    body: ReadableStream<Uint8Array>;
  }>;
  try {
    const blob = await openAsBlob(tarball);
    read = blob
      .stream()
      .pipeThrough(new DecompressionStream("gzip"))
      .pipeThrough(createTarDecoder({ strict: true }));
  } catch {
    throw refusal(`${who}'s tarball can't be read.`);
  }
  let sinceCheck = 0;
  // Folders already made: each made once, not once per file.
  const made = new Set<string>();
  try {
    for await (const { header, body } of read) {
      room();
      const inner = withinPackage(
        header.name.split("/").filter(Boolean).slice(1).join("/")
      );
      const plain =
        (header.type ?? "file") === "file" &&
        inner !== undefined &&
        inner !== "";
      if (!plain) {
        await body.cancel();
        continue;
      }
      const file = path.join(into, inner);
      const folder = path.dirname(file);
      if (!made.has(folder)) {
        await mkdir(folder, { recursive: true });
        made.add(folder);
      }
      const handle = await open(file, "wx");
      try {
        for await (const part of body) {
          sinceCheck += part.byteLength;
          if (sinceCheck >= 1024 * 1024) {
            sinceCheck = 0;
            room();
          }
          await handle.write(part);
        }
      } finally {
        await handle.close();
      }
    }
  } catch (error) {
    if (error instanceof StoreError) {
      throw error;
    }
    if (codeOf(error) === "ENAMETOOLONG") {
      throw refusal(`${who} has a path longer than a file system holds.`);
    }
    if (isSystemError(error)) {
      throw error;
    }
    throw refusal(`${who}'s tarball can't be read.`);
  }
};

/** `from`'s files, hard-linked under `to`, its folders made, the disk checked for each (`room`). */
const linkedTree = async (
  from: string,
  to: string,
  room: () => void
): Promise<void> => {
  room();
  await mkdir(to, { recursive: true });
  for (const entry of await readdir(from, { withFileTypes: true })) {
    const source = path.join(from, entry.name);
    const target = path.join(to, entry.name);
    // oxlint-disable-next-line no-await-in-loop -- one entry after another
    await (entry.isDirectory()
      ? linkedTree(source, target, room)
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
  /** The disk past this build's floor: a `full` error. */
  const room = (): void => {
    checkRoom(root, limits);
  };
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
      try {
        await make(making);
      } catch (error) {
        const code = codeOf(error);
        throw code === "ENOSPC" || code === "EDQUOT"
          ? new StoreError("The builder's disk is full for this build.", "full")
          : error;
      }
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
      const tarball = path.join(into, "tarball.tgz");
      if ((await downloaded(response, tarball, room)) !== sha512) {
        throw refusal(
          `${who}'s tarball doesn't match the integrity in the lock.`
        );
      }
      await unpack(tarball, path.join(into, "package"), who, room);
      await rm(tarball);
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
            path.join(modules, locked.name),
            room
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
