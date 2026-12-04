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
 * Each is made in a folder of its own under this fetch's `work/` folder,
 * a `complete` marker written last, then renamed into place: a folder
 * without its marker (from a process stopped half-way) is made again,
 * never trusted; one another fetch completed first is kept. Each use
 * touches the marker, so the server can clear the least recently used
 * first (cache.ts).
 *
 * No package is held to a size, a file count or a depth. A fetch is held
 * to what protects the instance:
 * - its share of the disk (`budget`): every byte written and every file,
 *   folder and link charged one block of the disk, as each takes at least
 *   that, so millions of empty files or folders end at the same share as
 *   a huge file would, on a disk that counts inodes or one that doesn't;
 *   and the disk's own free bytes and inodes (`DiskFloor`), as other
 *   fetches write beside it;
 * - progress, while a version downloads: at least `progressBytes` of it
 *   must arrive every `progressMs`, or the registry that stalls or drips
 *   is cut (unavailable, to try again). No total time: a large version
 *   from a slow mirror takes what it takes. Unpacking, which is the
 *   instance's own work, is bounded by the share alone.
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync, statfsSync } from "node:fs";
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
  utimes,
  writeFile,
} from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream";
import { createGunzip } from "node:zlib";

import { graspLockHash, npmTarballPath } from "@grasp-os/shared/packages";
import type { GraspLock, LockedPackage } from "@grasp-os/shared/packages";
import { createTarDecoder } from "modern-tar";

/**
 * Why a package can't be used: `refused`, the same every time (a version
 * that doesn't match the lock or can't be unpacked), `full`, the fetch
 * reached its share of the disk (the server clears what it can and goes
 * on, cache.ts), or `unavailable`, which may pass (the registry or the
 * disk, now).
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

/** The fetch reached its share of the disk. */
const full = (): StoreError =>
  new StoreError("The builder's disk is full for this fetch.", "full");

/** The free bytes and inodes below which the store stops writing, this fetch. */
export interface DiskFloor {
  bytes: number;
  inodes: number;
}

/** What one fetch is held to. */
export interface StoreLimits extends DiskFloor {
  /** Bytes it may write, each file, folder and link charged one block. */
  budget: number;
  /** Bytes of a version that must move, downloading or unpacking, every `progressMs`. */
  progressBytes: number;
  progressMs: number;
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

/** An error's system code, if it has one. */
const codeOf = (error: unknown): unknown =>
  typeof error === "object" && error !== null
    ? Reflect.get(error, "code")
    : undefined;

/** Whether `error` is the system's (a full disk, too many open files, a missing folder): never the package's fault. */
export const isSystemError = (error: unknown): boolean => {
  const code = codeOf(error);
  return typeof code === "string" && /^E[A-Z]+$/u.test(code);
};

/**
 * A meter of one version's progress: `moved` counts its bytes; every
 * `progressMs` it must have moved `progressBytes`, else it is stalled
 * and `onStall` runs. `stop` ends it.
 */
const meterOf = (limits: StoreLimits, onStall?: () => void) => {
  let moved = 0;
  let stalled = false;
  const timer = setInterval(() => {
    if (moved < limits.progressBytes) {
      stalled = true;
      clearInterval(timer);
      onStall?.();
    }
    moved = 0;
  }, limits.progressMs);
  return {
    moved: (bytes: number): void => {
      moved += bytes;
    },
    stalled: (): boolean => stalled,
    stop: (): void => {
      clearInterval(timer);
    },
  };
};

/** Marks `at` as used now, for the least recently used to go first. */
const touched = async (at: string): Promise<void> => {
  const now = new Date();
  try {
    await utimes(path.join(at, "complete"), now, now);
  } catch {
    // Cleared meanwhile: made again by whoever needs it.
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

/** The store at `root`, fetching from `packagesUrl`, held to `limits`, its unfinished folders in `work/<workName>`. */
export const storeAt = (
  root: string,
  packagesUrl: string,
  limits: StoreLimits,
  workName = "shared"
) => {
  const files = path.join(root, "files");
  const locks = path.join(root, "locks");
  const work = path.join(root, "work", workName);
  let charged = 0;
  let block = 0;
  /** The disk past this fetch's share, or past its floor as others write beside it: `full`. */
  const room = (): void => {
    const disk = statfsSync(root);
    block ||= disk.bsize;
    if (
      charged > limits.budget ||
      disk.bavail * disk.bsize < limits.bytes ||
      disk.ffree < limits.inodes
    ) {
      throw full();
    }
  };
  /** `bytes` written, against the share. */
  const charge = (bytes: number): void => {
    charged += bytes;
    if (charged > limits.budget) {
      throw full();
    }
  };
  /** One file, folder or link made, against the share. */
  const entry = (): void => {
    charge(block || 4096);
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
  /**
   * `make` into a fresh folder under `work/`, marked complete last, then
   * renamed to `at`; nothing if `at` is complete, before or after (another
   * fetch made it first).
   */
  const madeAt = async (
    at: string,
    make: (into: string) => Promise<void>
  ): Promise<void> => {
    const marker = path.join(at, "complete");
    if (existsSync(marker)) {
      await touched(at);
      return;
    }
    await mkdir(work, { recursive: true });
    room();
    // Whatever fails, what it made stays in this fetch's own folder, which
    // the server moves aside and deletes in the background (build.ts,
    // `fetchStep`): nothing is deleted here.
    const making = await mkdtemp(path.join(work, "making-"));
    try {
      await make(making);
    } catch (error) {
      const code = codeOf(error);
      throw code === "ENOSPC" || code === "EDQUOT" ? full() : error;
    }
    // Readable by the build's user, which only reads the store: a
    // temporary folder is made for its owner alone.
    await chmod(making, 0o755);
    await writeFile(path.join(making, "complete"), "");
    if (existsSync(marker)) {
      return;
    }
    if (existsSync(at)) {
      // Unmarked: what a stopped process left, moved into this fetch's
      // folder with the rest.
      await rename(at, await mkdtemp(path.join(work, "stale-")));
    }
    await mkdir(path.dirname(at), { recursive: true });
    try {
      await rename(making, at);
    } catch (error) {
      if (!existsSync(marker)) {
        throw error;
      }
    }
  };
  /** `response`'s body written to `file` as it comes, its SHA-512 (base64) taken on the way, `meter` told of each part. */
  const downloaded = async (
    response: Response,
    file: string,
    meter: ReturnType<typeof meterOf>
  ): Promise<string> => {
    const hash = createHash("sha512");
    const handle = await open(file, "wx");
    entry();
    let sinceCheck = 0;
    try {
      for await (const part of response.body ?? []) {
        meter.moved(part.byteLength);
        charge(part.byteLength);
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
  /**
   * Each plain file of the gzipped npm tarball at `tarball`, `package/`
   * taken off, written under `into` as it streams; the disk checked
   * before each entry and every MiB, each file and folder charged.
   * Links, devices, other non-files and paths that would leave the
   * package are read past.
   */
  const unpack = async (
    tarball: string,
    into: string,
    who: string
  ): Promise<void> => {
    const cannot = (): StoreError => refusal(`${who} can't be unpacked.`);
    // Node's own gunzip, fed to the tar decoder a chunk at a time as it
    // takes them: Node's web stream adapter for zlib (DecompressionStream)
    // can throw outside any caller on a long stream, stopping the process.
    const decoder = createTarDecoder({ strict: true });
    const writer = decoder.writable.getWriter();
    const gunzip = createGunzip();
    pipeline(createReadStream(tarball), gunzip, () => {
      // Its errors end the decoder below.
    });
    const feeding = async (): Promise<void> => {
      try {
        for await (const chunk of gunzip.iterator()) {
          if (Buffer.isBuffer(chunk)) {
            await writer.write(new Uint8Array(chunk));
          }
        }
        await writer.close();
      } catch (error) {
        gunzip.destroy();
        try {
          await writer.abort(error);
        } catch {
          // Stopped already, by the reader.
        }
      }
    };
    const fed = feeding();
    let sinceCheck = 0;
    try {
      for await (const { header, body } of decoder.readable) {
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
        // The folders this made, from the first it had to: each charged.
        const first = await mkdir(folder, { recursive: true });
        if (first !== undefined) {
          const made = path.relative(path.dirname(first), folder);
          charge((block || 4096) * made.split(path.sep).length);
        }
        entry();
        const handle = await open(file, "wx");
        try {
          for await (const part of body) {
            charge(part.byteLength);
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
      if (codeOf(error) === "ENAMETOOLONG" || !isSystemError(error)) {
        throw cannot();
      }
      throw error;
    } finally {
      gunzip.destroy();
      await fed;
    }
  };
  /** `from`'s files, hard-linked under `to`, its folders made and charged. */
  const linkedTree = async (from: string, to: string): Promise<void> => {
    room();
    entry();
    await mkdir(to, { recursive: true });
    for (const each of await readdir(from, { withFileTypes: true })) {
      const source = path.join(from, each.name);
      const target = path.join(to, each.name);
      // oxlint-disable-next-line no-await-in-loop -- one entry after another
      await (each.isDirectory()
        ? linkedTree(source, target)
        : link(source, target));
    }
  };
  /** Version `locked` fetched, checked and unpacked, unless it is already. */
  const fetched = async (
    locked: LockedPackage,
    signal?: AbortSignal
  ): Promise<void> => {
    const who = `${locked.name}@${locked.version}`;
    const notApproved = (): StoreError =>
      refusal(`${who} doesn't match its approved version.`);
    const sha512 = sha512Of(locked.integrity);
    if (sha512 === undefined) {
      throw notApproved();
    }
    await madeAt(keptAt(locked), async (into) => {
      const stop = new AbortController();
      const meter = meterOf(limits, () => {
        stop.abort();
      });
      const stalled = (): StoreError =>
        new StoreError(
          `The package registry stopped sending ${who}.`,
          "unavailable"
        );
      try {
        let response: Response;
        try {
          response = await fetch(
            new URL(npmTarballPath(locked.name, locked.version), packagesUrl),
            {
              headers: { "x-integrity": `sha512-${sha512}` },
              redirect: "error",
              signal:
                signal === undefined
                  ? stop.signal
                  : AbortSignal.any([signal, stop.signal]),
            }
          );
        } catch {
          throw meter.stalled()
            ? stalled()
            : new StoreError(`${who} can't be fetched now.`, "unavailable");
        }
        if (!response.ok) {
          await response.body?.cancel();
          if (response.status === 404) {
            throw refusal(`${who} is no longer available.`);
          }
          throw response.status === 403 || response.status === 422
            ? notApproved()
            : new StoreError(`${who} can't be fetched now.`, "unavailable");
        }
        const tarball = path.join(into, "tarball.tgz");
        let sha: string;
        try {
          sha = await downloaded(response, tarball, meter);
        } catch (error) {
          throw meter.stalled() ? stalled() : error;
        }
        if (sha !== sha512) {
          throw notApproved();
        }
        meter.stop();
        await unpack(tarball, path.join(into, "package"), who);
        await rm(tarball);
      } finally {
        meter.stop();
      }
    });
  };
  /**
   * Each of `lock`'s versions fetched, each integrity once; one of
   * `optional` (a types-only version) that is refused is left out rather
   * than failing them all. The lock's keys are its versions'
   * `name@version`, as `graspLockSchema` checks.
   */
  const fetchedAll = async (
    lock: GraspLock,
    optional: ReadonlySet<string> = new Set()
  ): Promise<void> => {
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
    /** Where version `locked` is kept, once fetched. */
    keptAt,
    /** Where version `locked`'s files are, once fetched. */
    filesOf: (locked: LockedPackage): string =>
      path.join(keptAt(locked), "package"),
    /** Whether version `locked` is fetched whole. */
    holds: (locked: LockedPackage): boolean =>
      existsSync(path.join(keptAt(locked), "complete")),
    /** Where `lock` is laid out. */
    layoutAt: async (lock: GraspLock): Promise<string> =>
      path.join(locks, await graspLockHash(lock)),
    fetchedAll,
    /**
     * `lock` laid out (above), each of its versions fetched first, each
     * integrity once; where the App's own packages are, for its entries to
     * resolve from.
     */
    laidOut: async (lock: GraspLock): Promise<string> => {
      await fetchedAll(lock);
      const at = path.join(locks, await graspLockHash(lock));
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
          entry();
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
      return path.join(at, "tree", "app");
    },
  };
};

export type Store = ReturnType<typeof storeAt>;
