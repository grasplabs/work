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
 * No package is held to a size, a file count or a depth of its own; a
 * build's packages together are held to what it may download, unpack and
 * hold in files and folders (settings.ts), counted as they stream. A
 * registry that stalls or drips (`progressBytes` every `progressMs`), or
 * a download short of or past its stated length, may pass: unavailable.
 *
 * What is final: only what the builder finds in bytes that match the
 * lock's integrity: an archive it can't unpack, verified tarballs past
 * `downloadBytes` together, or what they unpack to past `unpackedBytes`
 * or `entries` (each archive is unpacked only once it matched). Whatever
 * comes before a match (a status, bytes that don't match, a download
 * running past what is left of `downloadBytes`) may be a mirror behind or
 * a fault on the way in, so it is refused for now (`refusedForNow`), told
 * to the agent and never kept.
 */
import { createHash } from "node:crypto";
import { createReadStream, existsSync } from "node:fs";
import { mkdir, open, readFile, rm, symlink } from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream";
import { createGunzip } from "node:zlib";

import { npmTarballPath } from "@grasp-os/shared/packages";
import type { GraspLock, LockedPackage } from "@grasp-os/shared/packages";
import { createTarDecoder } from "modern-tar";

import { tooLargeToBuild } from "./settings.ts";
import type { BuilderLimits } from "./settings.ts";

/**
 * Why a package can't be used: `refused`, the same every time;
 * `refusedForNow`, the registry's answer, which may change (above); or
 * `unavailable`, which may pass (the registry, now).
 */
export class StoreError extends Error {
  override name = "StoreError";
  readonly kind: "refused" | "refusedForNow" | "unavailable";

  constructor(
    message: string,
    kind: "refused" | "refusedForNow" | "unavailable"
  ) {
    super(message);
    this.kind = kind;
  }
}

/** A refusal of the store's, the same every time. */
const refusal = (message: string): StoreError =>
  new StoreError(message, "refused");

/**
 * `target` without a query (`?…`) or a fragment (`#…`) after its start:
 * a `#` that begins it is an import map's name, not a fragment.
 */
export const withoutSuffix = (target: string): string => {
  const query = target.indexOf("?");
  const kept = query === -1 ? target : target.slice(0, query);
  const fragment = kept.indexOf("#", 1);
  return fragment === -1 ? kept : kept.slice(0, fragment);
};

/** Each string of `value`, through condition objects and arrays. */
const stringsOf = (value: unknown): string[] => {
  if (typeof value === "string") {
    return [value];
  }
  if (typeof value !== "object" || value === null) {
    return [];
  }
  return Object.values(value).flatMap(stringsOf);
};

/**
 * The first target of `manifest`, a package.json at `folder` inside its
 * package (`.` at its root, `/`-separated), that points outside the
 * package, if any: in its `main`, `module`, `browser`, `exports` or
 * `imports`, through conditions and arrays, patterns as they are. A
 * target points outside when, its query and fragment taken off, it is
 * absolute, a `file:` URL, has a backslash, or climbs out of the package
 * from its manifest's folder (a path), or through `..` at all (a name a
 * browser field or an import map maps to, which resolves in the lock).
 * Read from the manifest alone, so the answer never depends on what is
 * on the disk outside the package.
 */
export const outsideTarget = (
  manifest: unknown,
  folder: string
): string | undefined => {
  if (typeof manifest !== "object" || manifest === null) {
    return undefined;
  }
  const field = (key: string): unknown => Reflect.get(manifest, key);
  const browser = field("browser");
  // Always paths: `main`, `module`, a browser field that is one file, and
  // what `exports` maps to. A browser field's and an import map's targets
  // may be names.
  const paths = [
    field("main"),
    field("module"),
    typeof browser === "string" ? browser : undefined,
    ...stringsOf(field("exports")),
  ].filter((target): target is string => typeof target === "string");
  const either = [
    ...(typeof browser === "object" ? stringsOf(browser) : []),
    ...stringsOf(field("imports")),
  ];
  const leavesAsPath = (target: string): boolean => {
    const at = path.posix.normalize(path.posix.join(folder, target));
    return at === ".." || at.startsWith("../");
  };
  const outside = (target: string, isPath: boolean): boolean => {
    const plain = withoutSuffix(target);
    if (
      plain.includes("\\") ||
      plain.startsWith("file:") ||
      path.posix.isAbsolute(plain) ||
      /^[a-z]:/iu.test(plain)
    ) {
      return true;
    }
    return isPath || plain.startsWith(".")
      ? leavesAsPath(plain)
      : plain.split("/").includes("..");
  };
  return (
    paths.find((target) => outside(target, true)) ??
    either.find((target) => outside(target, false))
  );
};

/**
 * Refuses version `who` unpacked at `into` should any of its
 * package.json files (`manifests`, by their paths inside it) point
 * outside it (`outsideTarget`): told once, as it is unpacked, before
 * anything resolves through them, the same whether what it points to
 * exists or not. One that isn't JSON points nowhere.
 */
const pointsInside = async (
  into: string,
  manifests: readonly string[],
  who: string
): Promise<void> => {
  for (const inner of manifests) {
    let manifest: unknown;
    try {
      // oxlint-disable-next-line no-await-in-loop -- one manifest after another
      manifest = JSON.parse(await readFile(path.join(into, inner), "utf-8"));
    } catch {
      manifest = undefined;
    }
    if (outsideTarget(manifest, path.posix.dirname(inner)) !== undefined) {
      throw refusal(
        `${who} points to files outside itself, so it can't be used.`
      );
    }
  }
};

/** What one build's store is held to (settings.ts). */
export type StoreLimits = Pick<
  BuilderLimits,
  | "progressBytes"
  | "progressMs"
  | "fetchesAtOnce"
  | "downloadBytes"
  | "unpackedBytes"
  | "entries"
>;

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

/** Whether `error` is the system's (a full disk, too many open files, a missing folder): never the package's fault. */
export const isSystemError = (error: unknown): boolean => {
  const code = codeOf(error);
  return typeof code === "string" && /^E[A-Z]+$/u.test(code);
};

/**
 * `work` on each of `items`, at most `atOnce` at a time; the first failure
 * thrown (the build's process answers with it and exits, the rest with it).
 */
const eachAtMost = async <T>(
  items: readonly T[],
  atOnce: number,
  work: (item: T) => Promise<void>
): Promise<void> => {
  const left = [...items];
  await Promise.all(
    Array.from({ length: atOnce }, async () => {
      for (let item = left.shift(); item !== undefined; item = left.shift()) {
        // oxlint-disable-next-line no-await-in-loop -- each lane one at a time
        await work(item);
      }
    })
  );
};

/**
 * `response`'s body written to `file` as it comes, its SHA-512 (base64)
 * taken on the way, each part told to `took` first, which throws to stop
 * it there (the download then cancelled); undefined where it ended short
 * of, or past, the length it stated (the way it came, now). The gateway's
 * package store states it in `x-length`, as a body it streams reaches the
 * container chunked, without its `content-length`; a registry or mirror
 * reached directly states it in `content-length`.
 */
const downloaded = async (
  response: Response,
  file: string,
  took: (bytes: number) => void
): Promise<string | undefined> => {
  const hash = createHash("sha512");
  const handle = await open(file, "w");
  let received = 0;
  try {
    for await (const part of response.body ?? []) {
      took(part.byteLength);
      received += part.byteLength;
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
   * What the build's versions came to so far, together, against `limits`:
   * the bytes downloaded, verified or under way, which may never pass
   * `downloadBytes` (each tarball removed once unpacked or refused, so
   * the disk holds no more than it at once); and what they unpacked.
   */
  const held = { downloaded: 0, unpacked: 0, entries: 0 };
  /** Counts `amount` more of `what` unpacked: past its limit, the packages are too large, for good. */
  const count = (
    what: "unpacked" | "entries",
    amount: number,
    limit: number
  ): void => {
    held[what] += amount;
    if (held[what] > limit) {
      throw refusal(tooLargeToBuild);
    }
  };
  /** The registry's base: a mirror's own path kept, as each version's path is joined to it. */
  const base = packagesUrl.endsWith("/") ? packagesUrl : `${packagesUrl}/`;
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
  ): Promise<string[]> => {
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
            count("unpacked", chunk.byteLength, limits.unpackedBytes);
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
    /** Each package.json written, by its path inside the package. */
    const manifests: string[] = [];
    /**
     * Each folder made in `into`: an entry as each of the archive's is
     * (`entries`), whether written or read past.
     */
    const folders = new Set<string>();
    const folderOf = async (file: string): Promise<void> => {
      const made: string[] = [];
      for (
        let folder = path.dirname(file);
        folder !== into && !folders.has(folder);
        folder = path.dirname(folder)
      ) {
        made.push(folder);
      }
      for (const folder of made) {
        folders.add(folder);
        count("entries", 1, limits.entries);
      }
      await mkdir(path.dirname(file), { recursive: true });
    };
    try {
      for await (const { header, body } of decoder.readable) {
        count("entries", 1, limits.entries);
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
        if (path.posix.basename(inner) === "package.json") {
          manifests.push(inner);
        }
        await folderOf(file);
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
      // file twice. The disk's own (full, broken) go as they are (build.ts).
      if (!isSystemError(error) || archiveCodes.has(String(codeOf(error)))) {
        throw cannot();
      }
      throw error;
    } finally {
      gunzip.destroy();
      await fed;
    }
    return manifests;
  };
  /** Version `locked` fetched, checked and unpacked into its folder. */
  const fetched = async (locked: LockedPackage): Promise<void> => {
    const who = `${locked.name}@${locked.version}`;
    const notApproved = (): StoreError =>
      new StoreError(
        `${who} doesn't match its approved version.`,
        "refusedForNow"
      );
    const sha512 = sha512Of(locked.integrity);
    if (sha512 === undefined) {
      // The lock's own integrity names no SHA-512: the same every time.
      throw refusal(`${who} doesn't match its approved version.`);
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
    /** May pass: the registry stalled or failed, or a body came short or long (a log's code, naming no package). */
    const unavailable = (why = "registry"): StoreError =>
      new StoreError(stop.signal.aborted ? "stalled" : why, "unavailable");
    /**
     * The version downloaded once to `tarball`: its SHA-512 (base64) and
     * its bytes, counted as they come with every download of the build
     * (`held.downloaded`). Past `downloadBytes`, cancelled at once, too
     * large for now: bytes that don't match the integrity aren't the
     * package's size, and are never fetched again. A download that
     * doesn't match is let go of from the count.
     */
    const downloadedOnce = async (): Promise<{
      sha: string;
      bytes: number;
    }> => {
      let response: Response;
      try {
        response = await fetch(
          new URL(npmTarballPath(locked.name, locked.version).slice(1), base),
          {
            headers: { "x-integrity": `sha512-${sha512}` },
            redirect: "error",
            signal: stop.signal,
          }
        );
      } catch {
        throw unavailable();
      }
      if (!response.ok) {
        await response.body?.cancel();
        // The registry's answer about the version, never final (above).
        if (response.status === 404) {
          throw new StoreError(
            `${who} is no longer available.`,
            "refusedForNow"
          );
        }
        throw response.status === 403 || response.status === 422
          ? notApproved()
          : unavailable();
      }
      let sha: string | undefined;
      let bytes = 0;
      try {
        sha = await downloaded(response, tarball, (part) => {
          moved += part;
          if (held.downloaded + part > limits.downloadBytes) {
            throw new StoreError(tooLargeToBuild, "refusedForNow");
          }
          bytes += part;
          held.downloaded += part;
        });
      } catch (error) {
        held.downloaded -= bytes;
        // Past the build's bytes, or the disk's own (full: build.ts), else
        // the registry's.
        if (error instanceof StoreError) {
          throw error;
        }
        throw isSystemError(error) && !stop.signal.aborted
          ? error
          : unavailable();
      }
      // Short of or past what it said: may pass, never a mismatch kept
      // for good.
      if (sha === undefined) {
        held.downloaded -= bytes;
        downloads.wrongLength += 1;
        throw unavailable("wrong length");
      }
      if (sha !== sha512) {
        held.downloaded -= bytes;
      }
      return { sha, bytes };
    };
    try {
      // Bytes that don't match, though as many as were stated, may be the
      // way in's fault, which a second download doesn't repeat: the
      // version is refused only when it doesn't match twice.
      const { sha } = await downloadedOnce();
      if (sha !== sha512) {
        downloads.refetched += 1;
        const again = await downloadedOnce();
        if (again.sha !== sha512) {
          throw notApproved();
        }
      }
      await pointsInside(into, await unpack(tarball, into, who), who);
    } finally {
      clearInterval(meter);
      // Unpacked, refused or cut: its disk is free again for the others.
      await rm(tarball, { force: true });
    }
  };
  /**
   * Each of `lock`'s versions fetched; one of `optional` (a types-only
   * version) refused, for good or for now, is left out rather than
   * failing them all, unless the build's packages are too large.
   */
  const fetchedAll = async (
    lock: GraspLock,
    optional: ReadonlySet<string> = new Set()
  ): Promise<void> => {
    await eachAtMost(
      Object.values(lock.packages),
      limits.fetchesAtOnce,
      async (locked) => {
        try {
          await fetched(locked);
        } catch (error) {
          const key = `${locked.name}@${locked.version}`;
          if (
            !optional.has(key) ||
            !(error instanceof StoreError) ||
            error.kind === "unavailable" ||
            error.message === tooLargeToBuild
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
    },
  };
};

export type Store = ReturnType<typeof storeAt>;
