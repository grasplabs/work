/**
 * The builder's packages on disk, read by Rolldown's own resolver, written
 * only by the store's process (child.ts, `store`), as the store's user.
 *
 * - `files/<name>/<version>/<sha512>/package/`: each version unpacked once,
 *   keyed by its name, version and integrity, fetched from `packagesUrl`
 *   by the npm registry's tarball path and checked against the lock's
 *   integrity before a byte of it is unpacked: first that as many bytes
 *   came as were stated, then their SHA-512, refused only when a second
 *   download doesn't match either. Public package files, never written
 *   again.
 * - `locks/<lock hash>/tree/`: one lock laid out as pnpm lays out a
 *   project, `<name@version>/node_modules/<name>` holding the version's
 *   files (hard links to `files/`) with its own lock edges beside it as
 *   links, and `app/node_modules/` the App's own packages. A bare import
 *   then reaches only what the importing version depends on in the lock,
 *   by plain resolution, as there is no `node_modules` above the store.
 *
 * Each is made in a folder of its own under this fetch's `work/` folder,
 * its `complete` marker written last, then renamed into place: a folder
 * without its marker (from a process stopped half-way) is made again,
 * never trusted; one another fetch completed first is kept. Nothing is
 * deleted here: what a fetch leaves in its `work/` folder, the server
 * moves aside and deletes in the background (build.ts, `fetchStep`).
 *
 * No package is held to a size, a file count or a depth. A fetch is held
 * to what protects the instance:
 * - its `budget` of the disk, the same for every fetch: every byte and
 *   every file, folder and link it takes charged, each of those a block of
 *   the disk, as each takes at least that, so millions of empty files or
 *   folders end where a huge file would. Each version and layout keeps
 *   its charge in its marker, and one already kept is charged again, so
 *   a lock is charged the same whatever the store holds: past the budget
 *   it is refused, the same every time. A disk that fills because of
 *   other fetches is the disk's, now: unavailable;
 * - progress, while a version downloads: at least `progressBytes` of it
 *   must arrive every `progressMs`, or the registry that stalls or drips
 *   is cut (unavailable). No total time: a large version from a slow
 *   mirror takes what it takes.
 */
import { createHash } from "node:crypto";
import {
  createReadStream,
  existsSync,
  readFileSync,
  statfsSync,
} from "node:fs";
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
import { pipeline } from "node:stream";
import { createGunzip } from "node:zlib";

import { graspLockHash, npmTarballPath } from "@grasp-os/shared/packages";
import type { GraspLock, LockedPackage } from "@grasp-os/shared/packages";
import { createTarDecoder } from "modern-tar";

/**
 * Why a package can't be used: `refused`, the same every time, or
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

/** What one fetch is held to. */
export interface StoreLimits {
  /** Bytes it may take, each file, folder and link charged a block. */
  budget: number;
  /** Bytes of a version that must arrive, as it downloads, every `progressMs`. */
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

/** System errors an archive's own paths cause, the same for the same archive. */
const archiveCodes = new Set([
  "ENAMETOOLONG",
  "ENOTDIR",
  "EEXIST",
  "EISDIR",
  // A name the file system refuses (one that only takes UTF-8, say).
  "EILSEQ",
  "EINVAL",
]);

/** Whether `error` is the system's (a full disk, too many open files, a missing folder): never the package's fault. */
export const isSystemError = (error: unknown): boolean => {
  const code = codeOf(error);
  return typeof code === "string" && /^E[A-Z]+$/u.test(code);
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
  /**
   * This fetch's downloads that came wrong: second downloads after bytes
   * that didn't match (`refetched`) and bodies short of or past their
   * stated length (`wrongLength`), for the server's log. Each is a fault
   * on the way in or at the registry, which staging should show is rare.
   */
  const downloads = { refetched: 0, wrongLength: 0 };
  /** `bytes` taken, against the budget: past it, refused. */
  const charge = (bytes: number): void => {
    charged += bytes;
    if (charged > limits.budget) {
      throw refusal(
        "The App's packages are too large to use together. Choose fewer or smaller packages."
      );
    }
  };
  /** One block of the disk, what a file, folder or link takes at least. */
  const blockOf = (): number => {
    block ||= statfsSync(root).bsize;
    return block;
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
   * `make` into a fresh folder under `work/`, charged through `take`,
   * marked complete last with what it took, then renamed to `at`. One
   * already complete is charged what its marker says, and kept.
   */
  const madeAt = async (
    at: string,
    make: (into: string, take: (bytes: number) => void) => Promise<void>
  ): Promise<void> => {
    const marker = path.join(at, "complete");
    if (existsSync(marker)) {
      charge(Number(readFileSync(marker, "utf-8")) || 0);
      return;
    }
    await mkdir(work, { recursive: true });
    const making = await mkdtemp(path.join(work, "making-"));
    let took = 0;
    try {
      await make(making, (bytes) => {
        took += bytes;
        charge(bytes);
      });
    } catch (error) {
      const code = codeOf(error);
      throw code === "ENOSPC" || code === "EDQUOT"
        ? new StoreError("The builder's disk is full right now.", "unavailable")
        : error;
    }
    // Readable by the build's user, which only reads the store: a
    // temporary folder is made for its owner alone.
    await chmod(making, 0o755);
    await writeFile(path.join(making, "complete"), String(took));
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
  /**
   * `response`'s body written to `file` as it comes, its SHA-512 (base64)
   * taken on the way, each part told to `moved`; undefined where it ended
   * short of, or past, the length it stated (the way it came, now). The
   * gateway's package store states it in `x-length`, as a body it streams
   * reaches the container chunked, without its `content-length`; a
   * registry or mirror reached directly states it in `content-length`.
   */
  const downloaded = async (
    response: Response,
    file: string,
    take: (bytes: number) => void,
    moved: (bytes: number) => void
  ): Promise<string | undefined> => {
    const hash = createHash("sha512");
    const handle = await open(file, "wx");
    take(blockOf());
    let received = 0;
    try {
      for await (const part of response.body ?? []) {
        received += part.byteLength;
        moved(part.byteLength);
        take(part.byteLength);
        hash.update(part);
        await handle.write(part);
      }
    } finally {
      await handle.close();
    }
    const stated = Number(
      response.headers.get("x-length") ??
        response.headers.get("content-length") ??
        Number.NaN
    );
    return Number.isSafeInteger(stated) && received !== stated
      ? undefined
      : hash.digest("base64");
  };
  /**
   * Each plain file of the gzipped npm tarball at `tarball`, `package/`
   * taken off, written under `into` as it streams; every byte it
   * decompresses and each file and folder it makes charged (`take`). Links, devices, other non-files and paths that
   * would leave the package are read past.
   */
  const unpack = async (
    tarball: string,
    into: string,
    who: string,
    take: (bytes: number) => void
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
            // Every byte it decompresses, headers and what is read past
            // included, against the budget.
            take(chunk.byteLength);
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
    try {
      for await (const { header, body } of decoder.readable) {
        const inner = withinPackage(
          header.name.split("/").filter(Boolean).slice(1).join("/")
        );
        if (
          (header.type ?? "file") !== "file" ||
          inner === undefined ||
          inner === ""
        ) {
          await body.cancel();
          continue;
        }
        const file = path.join(into, inner);
        const folder = path.dirname(file);
        // The folders this made, from the first it had to: each charged.
        const first = await mkdir(folder, { recursive: true });
        if (first !== undefined) {
          const made = path.relative(path.dirname(first), folder);
          take(blockOf() * made.split(path.sep).length);
        }
        take(blockOf());
        const handle = await open(file, "wx");
        try {
          for await (const part of body) {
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
      // What the archive's own paths cause, the same every time: a path
      // too long, a file where a folder must be or the other way round, a
      // file twice. The disk's own failures (full, broken) may pass.
      if (!isSystemError(error) || archiveCodes.has(String(codeOf(error)))) {
        throw cannot();
      }
      throw error;
    } finally {
      gunzip.destroy();
      await fed;
    }
  };
  /** `from`'s files, hard-linked under `to`, its folders made and charged. */
  const linkedTree = async (
    from: string,
    to: string,
    take: (bytes: number) => void
  ): Promise<void> => {
    take(blockOf());
    await mkdir(to, { recursive: true });
    for (const each of await readdir(from, { withFileTypes: true })) {
      const source = path.join(from, each.name);
      const target = path.join(to, each.name);
      // oxlint-disable-next-line no-await-in-loop -- one entry after another
      await (each.isDirectory()
        ? linkedTree(source, target, take)
        : link(source, target));
    }
  };
  /** Version `locked` fetched, checked and unpacked, unless it is already. */
  const fetched = async (
    locked: LockedPackage,
    signal: AbortSignal
  ): Promise<void> => {
    const who = `${locked.name}@${locked.version}`;
    const notApproved = (): StoreError =>
      refusal(`${who} doesn't match its approved version.`);
    const sha512 = sha512Of(locked.integrity);
    if (sha512 === undefined) {
      throw notApproved();
    }
    /** The version downloaded, checked and unpacked into `into`. */
    const fetchedInto = async (
      into: string,
      take: (bytes: number) => void,
      stop: AbortController,
      moved: (bytes: number) => void
    ): Promise<void> => {
      const unavailable = (): StoreError =>
        new StoreError(
          stop.signal.aborted
            ? `The package registry stopped sending ${who}.`
            : `${who} can't be fetched now.`,
          "unavailable"
        );
      /** The version downloaded once to `tarball`: its SHA-512 (base64). */
      const downloadedOnce = async (
        tarball: string,
        takeOnce: (bytes: number) => void
      ): Promise<string> => {
        let response: Response;
        try {
          response = await fetch(
            new URL(npmTarballPath(locked.name, locked.version), packagesUrl),
            {
              headers: { "x-integrity": `sha512-${sha512}` },
              redirect: "error",
              signal: AbortSignal.any([signal, stop.signal]),
            }
          );
        } catch {
          throw unavailable();
        }
        if (!response.ok) {
          await response.body?.cancel();
          // The registry's, or the mirror's, answer about the version
          // itself: the same next time.
          if (response.status === 404) {
            throw refusal(`${who} is no longer available.`);
          }
          throw response.status === 403 || response.status === 422
            ? notApproved()
            : unavailable();
        }
        let sha: string | undefined;
        try {
          sha = await downloaded(response, tarball, takeOnce, moved);
        } catch (error) {
          throw error instanceof StoreError ? error : unavailable();
        }
        // Short of or past what it said: may pass, never a mismatch kept
        // for good.
        if (sha === undefined) {
          downloads.wrongLength += 1;
          throw unavailable();
        }
        return sha;
      };
      const tarball = path.join(into, "tarball.tgz");
      // Bytes that don't match, though as many as were stated, may be the
      // way in's fault, which a second download doesn't repeat: the
      // version is refused only when it doesn't match twice. What the
      // first took is given back, so a lock is charged the same either way.
      for (let attempt = 1; ; attempt += 1) {
        let took = 0;
        // oxlint-disable-next-line no-await-in-loop -- the second only after the first
        const sha = await downloadedOnce(tarball, (bytes) => {
          took += bytes;
          take(bytes);
        });
        if (sha === sha512) {
          break;
        }
        if (attempt === 2) {
          throw notApproved();
        }
        take(-took);
        downloads.refetched += 1;
        // oxlint-disable-next-line no-await-in-loop -- the second only after the first
        await rm(tarball);
      }
      await unpack(tarball, path.join(into, "package"), who, take);
      await rm(tarball);
    };
    await madeAt(keptAt(locked), async (into, take) => {
      // Cut unless `progressBytes` arrive every `progressMs`, from the
      // request on.
      const stop = new AbortController();
      let moved = 0;
      const meter = setInterval(() => {
        if (moved < limits.progressBytes) {
          stop.abort();
        }
        moved = 0;
      }, limits.progressMs);
      try {
        await fetchedInto(into, take, stop, (bytes) => {
          moved += bytes;
        });
      } finally {
        clearInterval(meter);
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
    /** This fetch's downloads that came wrong, so far. */
    downloads,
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
      await madeAt(at, async (making, take) => {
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
          take(blockOf());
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
            take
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
