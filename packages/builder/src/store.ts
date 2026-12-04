/**
 * One build's packages on disk, in its own folder, made for that build
 * alone and gone with it: each version of its lock fetched from
 * `packagesUrl` by the npm registry's tarball path, checked against its
 * integrity before a byte of it is unpacked, and laid out as pnpm lays out
 * a project, which Rolldown's own resolver reads:
 *
 * - `tree/<name@version>/node_modules/<name>/`: the version's files, with
 *   its own lock edges beside it as links (`tree/<name@version>/
 *   node_modules/<dependency>`);
 * - `tree/app/node_modules/`: the App's own packages, as links.
 *
 * A bare import then reaches only what the importing version depends on
 * in the lock, by plain resolution, as there is no `node_modules` above
 * the build's folder.
 *
 * No package is held to a size, a file count or a depth: a build has the
 * machine. A disk that fills is the build's packages too large to build
 * (`tooLargeToBuild`), the same every time on the same machine. A
 * registry that stalls or drips (`progressBytes` every `progressMs`), or
 * a download short of or past its stated length, may pass: unavailable.
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, open, rm, symlink } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream";
import { createGunzip } from "node:zlib";

import { npmTarballPath } from "@grasp-os/shared/packages";
import type { GraspLock, LockedPackage } from "@grasp-os/shared/packages";
import { createTarDecoder } from "modern-tar";

import { tooLargeToBuild } from "./settings.ts";

/**
 * Why a package can't be used: `refused`, the same every time, or
 * `unavailable`, which may pass (the registry, now).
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

/** What one build's store is held to (settings.ts). */
export interface StoreLimits {
  progressBytes: number;
  progressMs: number;
  fetchesAtOnce: number;
}

/** Whether `file` is a type declaration file, which only a types request reads. */
export const isDeclaration = (file: string): boolean =>
  /\.d\.[cm]?ts$/u.test(file);

/**
 * What a store is for: a build, which reads every file of a version but
 * its declarations (Rolldown never does), or a types request, which reads
 * only its declarations and package.json (types.ts). Each unpacks only
 * that: the declarations are half the files of some packages (21,502 of
 * the MUI icons' 43,010).
 */
export type StorePurpose = "build" | "types";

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
export const codeOf = (error: unknown): unknown =>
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

/** System errors of a disk that is full: the build too large for the machine. */
const fullCodes = new Set(["ENOSPC", "EDQUOT"]);

/** Whether `error` is the system's (a full disk, too many open files, a missing folder): never the package's fault. */
export const isSystemError = (error: unknown): boolean => {
  const code = codeOf(error);
  return typeof code === "string" && /^E[A-Z]+$/u.test(code);
};

/** `error` as the store answers it: a full disk is the build too large, the same every time. */
const asStoreError = (error: unknown): unknown =>
  fullCodes.has(String(codeOf(error)))
    ? new StoreError(tooLargeToBuild, "refused")
    : error;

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
  moved: (bytes: number) => void
): Promise<string | undefined> => {
  const hash = createHash("sha512");
  const handle = await open(file, "w");
  let received = 0;
  try {
    for await (const part of response.body ?? []) {
      received += part.byteLength;
      moved(part.byteLength);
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

/** The store of one build, in `dir`, fetching from `packagesUrl`, held to `limits`, for `purpose`. */
export const storeAt = (
  dir: string,
  packagesUrl: string,
  limits: StoreLimits,
  purpose: StorePurpose
) => {
  /** Whether file `inner` of a version is unpacked for `purpose`. */
  const wanted = (inner: string): boolean =>
    purpose === "build"
      ? !isDeclaration(inner)
      : isDeclaration(inner) || inner === "package.json";
  const tree = path.join(dir, "tree");
  /**
   * The build's downloads that came wrong: second downloads after bytes
   * that didn't match (`refetched`) and bodies short of or past their
   * stated length (`wrongLength`), for the log. Each is a fault on the
   * way in or at the registry, which staging should show is rare.
   */
  const downloads = { refetched: 0, wrongLength: 0 };
  /** Where version `locked`'s files are. */
  const filesOf = (locked: LockedPackage): string =>
    path.join(
      tree,
      versionFolder(locked.name, locked.version),
      "node_modules",
      locked.name
    );
  /**
   * Each plain file of the gzipped npm tarball at `tarball` the store's
   * purpose wants (`wanted`), `package/` taken off, written under `into` as
   * it streams; the whole tarball was checked against its integrity before.
   * Links, devices, other non-files and paths that would leave the package
   * are read past.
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
    try {
      for await (const { header, body } of decoder.readable) {
        const inner = withinPackage(
          header.name.split("/").filter(Boolean).slice(1).join("/")
        );
        if (
          (header.type ?? "file") !== "file" ||
          inner === undefined ||
          inner === "" ||
          !wanted(inner)
        ) {
          // Read past, to its end: the decoder moves on only once it is.
          await body.pipeTo(new WritableStream());
          continue;
        }
        const file = path.join(into, inner);
        await mkdir(path.dirname(file), { recursive: true });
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
      if (error instanceof StoreError || fullCodes.has(String(codeOf(error)))) {
        throw error;
      }
      // What the archive's own paths cause, the same every time: a path
      // too long, a file where a folder must be or the other way round, a
      // file twice. The disk's own failures (broken) may pass.
      if (!isSystemError(error) || archiveCodes.has(String(codeOf(error)))) {
        throw cannot();
      }
      throw error;
    } finally {
      gunzip.destroy();
      await fed;
    }
  };
  /** Version `locked` fetched, checked and unpacked into its folder. */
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
    const into = filesOf(locked);
    await mkdir(into, { recursive: true });
    const tarball = path.join(
      dir,
      `${versionFolder(locked.name, locked.version)}.tgz`
    );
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
    const unavailable = (): StoreError =>
      new StoreError(
        stop.signal.aborted
          ? `The package registry stopped sending ${who}.`
          : `${who} can't be fetched now.`,
        "unavailable"
      );
    /** The version downloaded once to `tarball`: its SHA-512 (base64). */
    const downloadedOnce = async (): Promise<string> => {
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
        sha = await downloaded(response, tarball, (bytes) => {
          moved += bytes;
        });
      } catch (error) {
        if (fullCodes.has(String(codeOf(error)))) {
          throw error;
        }
        throw unavailable();
      }
      // Short of or past what it said: may pass, never a mismatch kept
      // for good.
      if (sha === undefined) {
        downloads.wrongLength += 1;
        throw unavailable();
      }
      return sha;
    };
    try {
      // Bytes that don't match, though as many as were stated, may be the
      // way in's fault, which a second download doesn't repeat: the
      // version is refused only when it doesn't match twice.
      if ((await downloadedOnce()) !== sha512) {
        downloads.refetched += 1;
        if ((await downloadedOnce()) !== sha512) {
          throw notApproved();
        }
      }
      await unpack(tarball, into, who);
      await rm(tarball);
    } catch (error) {
      throw asStoreError(error);
    } finally {
      clearInterval(meter);
    }
  };
  /**
   * Each of `lock`'s versions fetched; one of `optional` (a types-only
   * version) that is refused is left out rather than failing them all.
   */
  const fetchedAll = async (
    lock: GraspLock,
    optional: ReadonlySet<string> = new Set()
  ): Promise<void> => {
    await eachAtMost(
      Object.values(lock.packages),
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
          await rm(filesOf(locked), { recursive: true, force: true });
        }
      }
    );
  };
  /** Links `name` in `modules` to version `version`'s folder of the layout. */
  const edge = async (
    modules: string,
    name: string,
    version: string
  ): Promise<void> => {
    const target = path.join(
      tree,
      versionFolder(name, version),
      "node_modules",
      name
    );
    const from = path.join(modules, name);
    await mkdir(path.dirname(from), { recursive: true });
    await symlink(path.relative(path.dirname(from), target), from, "dir");
  };
  return {
    downloads,
    filesOf,
    /** Whether version `locked` was fetched (a types-only one may not be). */
    holds: (locked: LockedPackage): boolean => existsSync(filesOf(locked)),
    fetchedAll,
    /**
     * `lock` fetched and laid out (above): where the App's own packages
     * are, for its entries to resolve from.
     */
    laidOut: async (lock: GraspLock): Promise<string> => {
      await fetchedAll(lock);
      try {
        for (const locked of Object.values(lock.packages)) {
          for (const [name, version] of Object.entries(locked.dependencies)) {
            // A package depending on its own name reaches itself.
            if (name !== locked.name) {
              // oxlint-disable-next-line no-await-in-loop -- one link after another
              await edge(
                path.join(
                  tree,
                  versionFolder(locked.name, locked.version),
                  "node_modules"
                ),
                name,
                version
              );
            }
          }
        }
        const app = path.join(tree, "app");
        await mkdir(path.join(app, "node_modules"), { recursive: true });
        for (const [name, version] of Object.entries(lock.direct)) {
          // oxlint-disable-next-line no-await-in-loop -- as above
          await edge(path.join(app, "node_modules"), name, version);
        }
        return app;
      } catch (error) {
        throw asStoreError(error);
      }
    },
  };
};

export type Store = ReturnType<typeof storeAt>;
