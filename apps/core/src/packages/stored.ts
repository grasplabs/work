import { chunkBytes } from "@grasp-os/shared/chunks";
import { sha512Integrity, toBase64 } from "@grasp-os/shared/encoding";
import { log } from "@grasp-os/shared/log";
import {
  megabytes,
  packageErrors,
  packageLimits,
  packageStoreAnswerSchema,
  registryLimits,
  storedBlobSchema,
  storedPackageFormat,
  storedPackageSchema,
} from "@grasp-os/shared/packages";
import type {
  GraspLock,
  PackageTypesLock,
  StoredBlob,
  StoredPackage,
} from "@grasp-os/shared/packages";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { sdkArtifacts, storedPackages } from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { platformRunner } from "../platform-sandbox.ts";
import type { PlatformEnv, PlatformRunner } from "../platform-sandbox.ts";
import { inOrderReader } from "../sandbox-session.ts";
import {
  artifactKey,
  newSeal,
  referencedArtifactKey,
} from "../sealed-artifacts.ts";

// Each npm package version a build may read, stored once for every App
// (the compiler's `packages/stored.ts` says how): its tarball fetched
// through connect, checked against the lock's integrity here, unpacked by
// the package builder into one blob of its files and an index, and kept
// as an artifact of the content-addressed store (sealed-artifacts.ts),
// named by a row of `stored_packages` by the tarball's integrity. Only an
// approved lock's versions are stored, as it first builds: asking for
// packages checks them the same way and keeps nothing. A build is handed
// where each of its lock's packages is, and reads only the files it
// loads, through `storedReader`. What could go wrong, and what stops it:
//
// - Storing other bytes than approved: a tarball is stored only once its
//   SHA-512 is the lock's integrity, which names the package version, so
//   one version's row can only ever hold what that version's tarball
//   makes; and only once a lock naming it is approved.
// - What the builder says of its blob: its SHA-256 names the artifact and
//   storage checks it as the bytes stream in; the index's is checked here
//   from the blob's last bytes.
// - Requests storing at once, or one cancelled mid-store: no request
//   waits on another's (workerd never runs a cancelled request's
//   continuations, so a turn it holds would never end). Each request
//   holds one tarball at a time (at most 16 MB), a piece and the index's
//   tail, less than a build held of its graph's tarballs before. A
//   cancelled store leaves an unnamed seal, which the retention sweep
//   collects, and an upload R2 never kept.
// - Two requests storing the same version at once: the artifact is
//   content-addressed, so the same bytes land once; the row is written
//   over with the same, and the other seal's references, which no row
//   names, go with the retention sweep.
// - A row of another format, or whose index doesn't read: never used;
//   the version is stored again over it.
// - A build reading what its lock doesn't name: the reader it is handed
//   knows only its lock's packages' artifacts.
// - Bytes changed or lost in storage: a build checks every range it reads
//   against the SHA-256 the index and the row give, uses nothing that
//   differs, and says which package (`corrupt`); its row is then dropped
//   (`forgetStored`), and the version stored again from its tarball. A
//   read storage doesn't answer is tried again, and is no corruption.
// - A revoked version: no approved lock names it (approvals.ts), so no
//   build is handed it. Its blob stays: package code is public, and a row
//   names nothing personal.

/** What storing and reading packages reads of core's env. */
export type StoredEnv = PlatformEnv &
  Pick<Env, "DB" | "CONNECT"> & {
    FILES: Pick<R2Bucket, "get" | "head" | "put">;
  };

/** One stored package version, as a build is pointed at it. */
export interface Stored {
  sha256: string;
  generation: string;
  size: number;
  index: StoredPackage;
}

/**
 * Why a package version, or a request's versions together, can't be
 * stored: what was said, the limit, when that is why, and the version
 * (`key`) or, for the request, what each version fetched took (`sizes`).
 */
export class StoreRefusedError extends Error {
  override name = "StoreRefusedError";
  readonly key: string | undefined;
  readonly refusals: readonly string[];
  readonly limit: string | undefined;
  readonly sizes: ReadonlyMap<string, number>;

  constructor(
    key: string | undefined,
    refusals: readonly string[],
    limit?: string,
    sizes: ReadonlyMap<string, number> = new Map()
  ) {
    super(refusals.join(" "));
    this.key = key;
    this.refusals = refusals;
    this.limit = limit;
    this.sizes = sizes;
  }
}

/** `text` read as JSON, or undefined where it doesn't read. */
const jsonOf = (text: unknown): unknown => {
  try {
    return typeof text === "string" ? JSON.parse(text) : undefined;
  } catch {
    return undefined;
  }
};

/** The stored versions among `integrities` there are, by integrity. */
const storedOf = async (
  env: StoredEnv,
  integrities: readonly string[]
): Promise<Map<string, Stored>> => {
  const rows = await drizzle(env.DB)
    .select({
      integrity: storedPackages.integrity,
      format: storedPackages.format,
      sha256: storedPackages.sha256,
      size: storedPackages.size,
      // As stored: text that may not read, never thrown on.
      index: sql<unknown>`${storedPackages.index}`,
      generation: sdkArtifacts.generation,
    })
    .from(storedPackages)
    .innerJoin(sdkArtifacts, eq(sdkArtifacts.sha256, storedPackages.sha256))
    .where(inList(storedPackages.integrity, integrities));
  // A row of another format, or whose index doesn't read, isn't one.
  return new Map(
    rows.flatMap(({ integrity, format, sha256, size, index, generation }) => {
      const parsed = storedPackageSchema.safeParse(jsonOf(index));
      return parsed.success && format === storedPackageFormat
        ? [[integrity, { sha256, generation, size, index: parsed.data }]]
        : [];
    })
  );
};

/** One version of a lock to store: its key, name, version and integrity. */
interface Locked {
  key: string;
  name: string;
  version: string;
  integrity: string;
}

/** Version `key`'s tarball from connect, checked against its integrity. */
const tarballOf = async (
  env: StoredEnv,
  { key, name, version, integrity }: Locked
): Promise<Uint8Array> => {
  let tarball: Uint8Array;
  try {
    tarball = await env.CONNECT.npmTarball({ name, version, integrity });
  } catch (error) {
    throw packageErrors.codeOf(error) === "package.too_large"
      ? new StoreRefusedError(
          key,
          [
            `The download of ${key} is more than ${megabytes(registryLimits.archiveBytes)}, the limit for one package.`,
          ],
          "tarball"
        )
      : error;
  }
  if ((await sha512Integrity(tarball)) !== integrity) {
    throw packageErrors.create("package.integrity_mismatch", { package: key });
  }
  return tarball;
};

/** How `work` ended, never thrown: observed as soon as it is asked for. */
const ended = async (
  work: Promise<unknown>
): Promise<{ failed: false } | { failed: true; error: unknown }> => {
  try {
    await work;
    return { failed: false };
  } catch (error) {
    return { failed: true, error };
  }
};

/** Where a blob is streaming to. */
export interface Upload {
  writer: WritableStreamDefaultWriter<Uint8Array>;
  /**
   * How the upload ended, read once the blob is written: observed from
   * the start, so storage refusing it before then is never an unhandled
   * rejection.
   */
  done: Promise<{ failed: false } | { failed: true; error: unknown }>;
}

/**
 * A blob of `size` bytes streaming into `files` at `key` as it is written,
 * checked by storage against `sha256`: the very bytes it names, or storage
 * refuses them. Its writer is closed once all of it is written, and
 * aborted (`abortUpload`) should what writes it fail.
 */
export const startUpload = (
  files: Pick<R2Bucket, "put">,
  key: string,
  size: number,
  sha256: string
): Upload => {
  const { readable, writable } = new FixedLengthStream(size);
  return {
    writer: writable.getWriter(),
    done: ended(files.put(key, readable, { sha256 })),
  };
};

/** Waits for `upload`, written whole and closed: throws what storage said. */
export const finishUpload = async (upload: Upload): Promise<void> => {
  await upload.writer.close();
  const put = await upload.done;
  if (put.failed) {
    throw put.error;
  }
};

/** Stops `upload` for `error`, leaving nothing kept. */
export const abortUpload = async (
  upload: Upload,
  error: unknown
): Promise<void> => {
  await Promise.allSettled([upload.writer.abort(error), upload.done]);
};

/**
 * Version `locked`, its tarball checked, unpacked by `runner`'s package
 * builder into its blob, which, with `keep`, streams into the artifact
 * store as it comes, checked by storage against the SHA-256 the builder
 * said first, and gets its row; without, is only counted: the check of a
 * version asked for. Core holds its tarball and a piece at a time, never
 * the blob. A refusal is a `StoreRefusedError`.
 */
const storePackage = async (
  env: StoredEnv,
  runner: PlatformRunner,
  locked: Locked,
  tarball: Uint8Array,
  keep: boolean
): Promise<StoredBlob> => {
  const { key, integrity } = locked;
  let said: StoredBlob | undefined;
  let upload: (Upload & { seal: string }) | undefined;
  let received = 0;
  // The blob's last pieces, from where its index starts: checked here.
  const tail: Uint8Array[] = [];
  const begin = async (blob: unknown): Promise<void> => {
    const parsed = storedBlobSchema.safeParse(blob);
    if (
      said !== undefined ||
      !parsed.success ||
      parsed.data.size > packageLimits.storedBytes ||
      parsed.data.index.at + parsed.data.index.length !== parsed.data.size
    ) {
      throw new TypeError("A stored package's blob isn't in its shape.");
    }
    said = parsed.data;
    if (keep) {
      const seal = newSeal();
      const at = await referencedArtifactKey(env, seal, said.sha256);
      upload = {
        seal,
        ...startUpload(env.FILES, at, said.size, said.sha256),
      };
    }
  };
  const write = async (piece: unknown): Promise<void> => {
    if (
      said === undefined ||
      !(piece instanceof Uint8Array) ||
      piece.byteLength > chunkBytes ||
      received + piece.byteLength > said.size
    ) {
      throw new TypeError("A piece of a stored package isn't in its shape.");
    }
    if (received + piece.byteLength > said.index.at) {
      tail.push(piece.subarray(Math.max(0, said.index.at - received)));
    }
    received += piece.byteLength;
    await upload?.writer.write(piece);
  };
  try {
    const answer = packageStoreAnswerSchema.safeParse(
      await runner.run("package-builder", "store", [
        key,
        tarball.byteLength,
        inOrderReader([[key, tarball]]),
        begin,
        write,
      ])
    );
    if (!answer.success) {
      throw new Error("The package builder answered a store in another shape.");
    }
    if (!answer.data.ok) {
      throw new StoreRefusedError(key, answer.data.refusals, answer.data.limit);
    }
    const { ok: _, ...blob } = answer.data;
    // What the builder says of its blob is checked like any input.
    const index = new Uint8Array(said?.index.length ?? 0);
    let at = 0;
    for (const part of tail) {
      index.set(part, at);
      at += part.byteLength;
    }
    if (
      said === undefined ||
      JSON.stringify(blob) !== JSON.stringify(said) ||
      received !== said.size ||
      at !== said.index.length ||
      toBase64(new Uint8Array(await crypto.subtle.digest("SHA-256", index))) !==
        said.index.sha256
    ) {
      throw new Error("The package builder's blob isn't what it said.");
    }
    if (upload !== undefined) {
      await finishUpload(upload);
      const row = {
        sealId: upload.seal,
        format: storedPackageFormat,
        sha256: said.sha256,
        size: said.size,
        index: said.index,
        createdAt: new Date(),
      };
      // Over a row of another format, or one that doesn't read, as over
      // another request's of the same version; the seal it named goes
      // with the retention sweep.
      await drizzle(env.DB)
        .insert(storedPackages)
        .values({ integrity, ...row })
        .onConflictDoUpdate({ target: storedPackages.integrity, set: row });
    }
    return said;
  } catch (error) {
    if (upload !== undefined) {
      await abortUpload(upload, error);
    }
    throw error;
  }
};

/** The versions of `packages` (a lock's, or its types-only part's), by key, sorted. */
const lockedOf = (packages: GraspLock["packages"]): Locked[] =>
  Object.entries(packages)
    .toSorted(([a], [b]) => (a < b ? -1 : 1))
    .map(([key, { name, version, integrity }]) => ({
      key,
      name,
      version,
      integrity,
    }));

/**
 * Checks, as packages are asked for, that each version of `lock` not
 * stored yet can be, as `storedPackagesOf` would, for `whose`, keeping
 * nothing: no artifact, no row. The tarballs it fetches together stop past
 * `packageLimits.archiveBytes`. A version that can't be stored, or that
 * bound, is a `StoreRefusedError`.
 */
export const checkStorable = async (
  env: StoredEnv,
  whose: string,
  lock: GraspLock
): Promise<void> => {
  const locked = lockedOf(lock.packages);
  const stored = await storedOf(
    env,
    locked.map(({ integrity }) => integrity)
  );
  const missing = locked.filter(({ integrity }) => !stored.has(integrity));
  if (missing.length === 0) {
    return;
  }
  const runner = platformRunner(env, whose);
  const sizes = new Map<string, number>();
  let fetched = 0;
  /** Checks `version`, its tarball counted with those before it. */
  const checked = async (version: Locked): Promise<void> => {
    const tarball = await tarballOf(env, version);
    fetched += tarball.byteLength;
    sizes.set(version.key, tarball.byteLength);
    if (fetched > packageLimits.archiveBytes) {
      throw new StoreRefusedError(
        undefined,
        [
          `Together the packages are more than ${megabytes(packageLimits.archiveBytes)} to download, the limit.`,
        ],
        "tarballs",
        sizes
      );
    }
    await storePackage(env, runner, version, tarball, false);
  };
  for (const version of missing) {
    // oxlint-disable-next-line no-await-in-loop -- one at a time: each holds a tarball
    await checked(version);
  }
};

/**
 * Each package of `lock` as stored, by `name@version`, storing those that
 * aren't yet (or are of another format), one at a time, for `whose`: what
 * a build of the approved lock reads. A version that can't be stored is
 * a `StoreRefusedError`.
 */
export const storedPackagesOf = async (
  env: StoredEnv,
  whose: string,
  lock: GraspLock
): Promise<Map<string, Stored>> => {
  const locked = lockedOf(lock.packages);
  const integrities = locked.map(({ integrity }) => integrity);
  let stored = await storedOf(env, integrities);
  const missing = locked.filter(({ integrity }) => !stored.has(integrity));
  // One builder for every store of the call: no esbuild runs, and each
  // store's tarball is let go before the next.
  const runner = missing.length === 0 ? undefined : platformRunner(env, whose);
  for (const version of missing) {
    if (runner !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- one store at a time: each holds a tarball
      const tarball = await tarballOf(env, version);
      // oxlint-disable-next-line no-await-in-loop -- as above
      await storePackage(env, runner, version, tarball, true);
    }
  }
  if (missing.length > 0) {
    stored = await storedOf(env, integrities);
  }
  return new Map(
    locked.map(({ key, integrity }) => {
      const one = stored.get(integrity);
      if (one === undefined) {
        throw new Error(`${key} wasn't stored.`);
      }
      return [key, one];
    })
  );
};

/**
 * Each package of an approved graph's types-only part (`types`) as stored,
 * by `name@version`,
 * storing those that aren't yet, one at a time, for `whose`: what the type
 * check reads of them, their declaration files. Stored whole, as any
 * version, since another lock may run the same one. One that can't be
 * stored for good (past a limit, or no longer served) is left out, logged:
 * its types are then missing, and what needs them is typed loosely, never
 * refused. Anything else (connect down, busy) fails the call, as for the
 * code: nothing is kept without those types, and the next check asks again.
 */
export const storedTypesOnlyOf = async (
  env: StoredEnv,
  whose: string,
  types: PackageTypesLock
): Promise<Map<string, Stored>> => {
  const locked = lockedOf(types.packages);
  const integrities = locked.map(({ integrity }) => integrity);
  let stored = await storedOf(env, integrities);
  const missing = locked.filter(({ integrity }) => !stored.has(integrity));
  const runner = missing.length === 0 ? undefined : platformRunner(env, whose);
  for (const version of missing) {
    if (runner !== undefined) {
      try {
        // oxlint-disable-next-line no-await-in-loop -- one store at a time: each holds a tarball
        const tarball = await tarballOf(env, version);
        // oxlint-disable-next-line no-await-in-loop -- as above
        await storePackage(env, runner, version, tarball, true);
      } catch (error) {
        const why = packageErrors.codeOf(error);
        if (
          !(error instanceof StoreRefusedError) &&
          why !== "package.not_found" &&
          why !== "package.too_large"
        ) {
          throw error;
        }
        log.warn("packages.types_not_stored", {
          package: version.key,
          code: packageErrors.codeOf(error) ?? "package.store_refused",
        });
      }
    }
  }
  if (missing.length > 0) {
    stored = await storedOf(env, integrities);
  }
  return new Map(
    locked.flatMap(({ key, integrity }) => {
      const one = stored.get(integrity);
      return one === undefined ? [] : [[key, one] as const];
    })
  );
};

/**
 * Drops the rows of `keys` of `packages` (a lock's, with its types-only
 * part's where they were read too), read back other than stored: the
 * next build stores each again from its tarball. Their seals' references,
 * which no row names then, go with the retention sweep, and their
 * artifacts once nothing else names them (sealed-artifacts.ts).
 */
export const forgetStored = async (
  env: StoredEnv,
  packages: GraspLock["packages"],
  keys: readonly string[]
): Promise<void> => {
  const integrities = keys.flatMap((key) => {
    const integrity = packages[key]?.integrity;
    return integrity === undefined ? [] : [integrity];
  });
  await drizzle(env.DB)
    .delete(storedPackages)
    .where(inList(storedPackages.integrity, integrities));
};

/**
 * The stored versions of `lock`, for a build that reads one package's at
 * a time (`of`): the rows read once for every version, and a version not
 * stored yet (or of another format) stored for `whose` as the build first
 * reaches it, so a graph's first build stores only what it builds, each
 * package built as soon as it is stored, one tarball held at a time.
 * `forget` drops versions read back other than stored, to store again. A
 * version that can't be stored is a `StoreRefusedError`.
 */
export const storedVersions = (
  env: StoredEnv,
  whose: string,
  lock: GraspLock
): {
  of: (key: string) => Promise<Stored>;
  forget: (corrupt: readonly string[]) => Promise<void>;
} => {
  const locked = new Map(
    lockedOf(lock.packages).map((version) => [version.key, version])
  );
  let rows: Promise<Map<string, Stored>> | undefined;
  let runner: PlatformRunner | undefined;
  return {
    of: async (key) => {
      const version = locked.get(key);
      if (version === undefined) {
        throw new Error(`${key} isn't a version of the lock.`);
      }
      rows ??= storedOf(
        env,
        [...locked.values()].map(({ integrity }) => integrity)
      );
      const known = await rows;
      const stored = known.get(version.integrity);
      if (stored !== undefined) {
        return stored;
      }
      runner ??= platformRunner(env, whose);
      await storePackage(
        env,
        runner,
        version,
        await tarballOf(env, version),
        true
      );
      const again = await storedOf(env, [version.integrity]);
      const fresh = again.get(version.integrity);
      if (fresh === undefined) {
        throw new Error(`${key} wasn't stored.`);
      }
      known.set(version.integrity, fresh);
      return fresh;
    },
    forget: async (corrupt) => {
      rows = undefined;
      await forgetStored(env, lock.packages, corrupt);
    },
  };
};

/** How many storage reads one build has waiting at once: core's request may have six. */
export const readsAtOnce = 6;

/** How far apart two reads of one blob may be and still go as one. */
const readGap = 16 * 1024;

/**
 * The longest range one storage read takes: what core holds of one read
 * at most, `readsAtOnce` of them at once.
 */
const readSpan = chunkBytes;

/**
 * What a build's reads read storage through: ranges of objects, as R2
 * answers them, and an object's size, to tell a range past its end from
 * a failed read.
 */
export interface RangeReads {
  get: (
    key: string,
    options: { range: { offset: number; length: number } }
  ) => Promise<{ arrayBuffer: () => Promise<ArrayBuffer> } | null>;
  head: (key: string) => Promise<{ size: number } | null>;
}

/** Object `key`'s size, 0 where it isn't there; unknown where storage didn't say. */
const sizeOf = async (
  files: RangeReads,
  key: string
): Promise<number | "unknown"> => {
  try {
    const object = await files.head(key);
    return object?.size ?? 0;
  } catch {
    return "unknown";
  }
};

/** How many times a storage read that fails is tried. */
const readTries = 3;

/**
 * `length` bytes from `offset` of object `key`, or none where the object
 * isn't there or ends before them: then the build finds the blob other
 * than stored, and it is stored again. R2, on Cloudflare and on-prem
 * alike, refuses a range past an object's end (10039) rather than answer
 * it short, so a read that fails is told apart by the object's size: one
 * that ends before the range is that; any other failure is storage not
 * answering, tried again up to `readTries` times, and no corruption.
 */
const rangeOf = async (
  files: RangeReads,
  key: string,
  offset: number,
  length: number
): Promise<Uint8Array> => {
  for (let tried = 1; ; tried += 1) {
    try {
      // oxlint-disable-next-line no-await-in-loop -- tried again only after a failure
      const object = await files.get(key, { range: { offset, length } });
      // oxlint-disable-next-line no-await-in-loop -- as above
      const bytes = object === null ? null : await object.arrayBuffer();
      return new Uint8Array(bytes ?? new ArrayBuffer(0));
    } catch (error) {
      // oxlint-disable-next-line no-await-in-loop -- as above
      const size = await sizeOf(files, key);
      if (size !== "unknown" && size < offset + length) {
        return new Uint8Array(0);
      }
      if (tried >= readTries) {
        throw error;
      }
    }
  }
};

/** One read a build asked for, waiting for its turn. */
interface Wanted {
  key: string;
  at: number;
  length: number;
  resolve: (bytes: Uint8Array) => void;
  reject: (error: unknown) => void;
}

/**
 * What a build reads storage through: `read(key, at, length)` answers that
 * range of `key`'s blob, of the packages `stored` alone, at most
 * `chunkBytes` at a time. At most `readsAtOnce` storage reads wait at
 * once; reads of one blob waiting together, near enough to each other,
 * go as one range, each answered its part.
 */
export const storedReader = (
  files: RangeReads,
  stored: ReadonlyMap<string, Pick<Stored, "sha256" | "generation" | "size">>
): ((key: unknown, at: unknown, length: unknown) => Promise<Uint8Array>) => {
  const waiting: Wanted[] = [];
  let active = 0;
  /** Reads `from` to `to` of `key`'s blob as one range: each of `taken` its part. */
  const fetched = async (
    key: string,
    from: number,
    to: number,
    taken: ReadonlySet<Wanted>
  ): Promise<void> => {
    try {
      const blob = stored.get(key);
      if (blob === undefined) {
        throw new RangeError(`${key} isn't one of the build's packages.`);
      }
      const bytes = await rangeOf(
        files,
        artifactKey(blob.sha256, blob.generation),
        from,
        to - from
      );
      // A blob that isn't there, or is shorter, answers what it has: the
      // build finds it isn't as stored, and it is stored again.
      for (const wanted of taken) {
        wanted.resolve(
          bytes.slice(wanted.at - from, wanted.at - from + wanted.length)
        );
      }
    } catch (error) {
      for (const wanted of taken) {
        wanted.reject(error);
      }
    } finally {
      active -= 1;
      // oxlint-disable-next-line no-use-before-define -- each starts the other
      start();
    }
  };
  /** The waiting read `first` and those of its blob near it, taken out of `waiting`. */
  const takeNear = (
    first: Wanted
  ): { from: number; to: number; taken: Set<Wanted> } => {
    // The reads of the same blob waiting, by where they start: the run
    // around the first that lie near each other, within one span.
    const same = [
      first,
      ...waiting.filter(({ key }) => key === first.key),
    ].toSorted((a, b) => a.at - b.at);
    let from = first.at;
    let to = first.at + first.length;
    const taken = new Set<Wanted>([first]);
    for (const wanted of same) {
      const begin = Math.min(from, wanted.at);
      const end = Math.max(to, wanted.at + wanted.length);
      if (
        !taken.has(wanted) &&
        wanted.at <= to + readGap &&
        wanted.at + wanted.length >= from - readGap &&
        end - begin <= readSpan
      ) {
        taken.add(wanted);
        from = begin;
        to = end;
      }
    }
    for (let index = waiting.length - 1; index >= 0; index -= 1) {
      const wanted = waiting[index];
      if (wanted !== undefined && taken.has(wanted)) {
        waiting.splice(index, 1);
      }
    }
    return { from, to, taken };
  };
  const start = (): void => {
    for (
      let first = active < readsAtOnce ? waiting.shift() : undefined;
      first !== undefined;
      first = active < readsAtOnce ? waiting.shift() : undefined
    ) {
      const { from, to, taken } = takeNear(first);
      active += 1;
      void fetched(first.key, from, to, taken);
    }
  };
  return async (key, at, length) => {
    const blob = typeof key === "string" ? stored.get(key) : undefined;
    if (
      blob === undefined ||
      typeof key !== "string" ||
      typeof at !== "number" ||
      typeof length !== "number" ||
      !Number.isSafeInteger(at) ||
      !Number.isSafeInteger(length) ||
      at < 0 ||
      length <= 0 ||
      length > chunkBytes ||
      at + length > blob.size
    ) {
      throw new RangeError("A read isn't of the build's packages.");
    }
    const { promise, resolve, reject } = Promise.withResolvers<Uint8Array>();
    waiting.push({ key, at, length, resolve, reject });
    start();
    return await promise;
  };
};
