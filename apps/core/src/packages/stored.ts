import { chunkBytes } from "@grasp-os/shared/chunks";
import {
  sha256HexOfBytes,
  sha512Integrity,
  toBase64,
} from "@grasp-os/shared/encoding";
import { log } from "@grasp-os/shared/log";
import {
  megabytes,
  packageErrors,
  packageLimits,
  packageStoreAnswerSchema,
  registryLimits,
  storedPackageSchema,
} from "@grasp-os/shared/packages";
import type { GraspLock, StoredPackage } from "@grasp-os/shared/packages";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/d1";

import { sdkArtifacts, storedPackages } from "../db/core/schema.ts";
import { inList } from "../db/d1.ts";
import { platformRunner } from "../platform-sandbox.ts";
import type { PlatformEnv, PlatformRunner } from "../platform-sandbox.ts";
import { inOrderReader } from "../sandbox-session.ts";
import { artifactKey, newSeal, storeArtifacts } from "../sealed-artifacts.ts";

// Each npm package version a build may read, stored once for every App
// (the compiler's `packages/stored.ts` says how): its tarball fetched
// through connect, checked against the lock's integrity here, unpacked by
// the package builder into one blob of its files and an index, and kept
// as an artifact of the content-addressed store (sealed-artifacts.ts),
// named by a row of `stored_packages` by the tarball's integrity. A build
// is handed where each of its lock's packages is, and reads only the
// files it loads, through `storedReader`. What could go wrong, and what
// stops it:
//
// - Storing other bytes than approved: a tarball is stored only once its
//   SHA-512 is the lock's integrity, which names the package version, so
//   one version's row can only ever hold what that version's tarball
//   makes.
// - Two requests storing the same version at once: the artifact is
//   content-addressed and its row's insert does nothing when one is there,
//   so the same bytes land once; the loser's seal is released.
// - A build reading what its lock doesn't name: the reader it is handed
//   knows only its lock's packages' artifacts.
// - Bytes changed or lost in storage: a build checks every range it reads
//   against the SHA-256 the index and the row give, uses nothing that
//   differs, and says which package (`corrupt`); its row is then dropped
//   (`forgetStored`), and the version stored again from its tarball.
// - A revoked version: no approved lock names it (approvals.ts), so no
//   build is handed it. Its blob stays: package code is public, and a row
//   names nothing personal.

/** What storing and reading packages reads of core's env. */
export type StoredEnv = PlatformEnv &
  Pick<Env, "DB" | "CONNECT"> & {
    FILES: Pick<R2Bucket, "get" | "put">;
  };

/** One stored package version, as a build is pointed at it. */
export interface Stored {
  sha256: string;
  generation: string;
  size: number;
  index: StoredPackage;
}

/** Why a package version can't be stored: what the builder said, and the limit, when that is why. */
export class StoreRefusedError extends Error {
  override name = "StoreRefusedError";
  readonly key: string;
  readonly refusals: readonly string[];
  readonly limit: string | undefined;

  constructor(key: string, refusals: readonly string[], limit?: string) {
    super(refusals.join(" "));
    this.key = key;
    this.refusals = refusals;
    this.limit = limit;
  }
}

/** The stored versions among `integrities` there are, by integrity. */
const storedOf = async (
  env: StoredEnv,
  integrities: readonly string[]
): Promise<Map<string, Stored>> => {
  const rows = await drizzle(env.DB)
    .select({
      integrity: storedPackages.integrity,
      sha256: storedPackages.sha256,
      size: storedPackages.size,
      index: storedPackages.index,
      generation: sdkArtifacts.generation,
    })
    .from(storedPackages)
    .innerJoin(sdkArtifacts, eq(sdkArtifacts.sha256, storedPackages.sha256))
    .where(inList(storedPackages.integrity, integrities));
  return new Map(
    rows.flatMap(({ integrity, sha256, size, index, generation }) => {
      const parsed = storedPackageSchema.safeParse(index);
      return parsed.success
        ? [[integrity, { sha256, generation, size, index: parsed.data }]]
        : [];
    })
  );
};

/** The last store asked for in this isolate: each waits for the one before. */
let storing: Promise<null> = Promise.resolve(null);

/** `work`, once the stores asked for before it in this isolate are done. */
const oneAtATime = async <Answer>(
  work: () => Promise<Answer>
): Promise<Answer> => {
  const before = storing;
  const { promise, resolve } = Promise.withResolvers<null>();
  storing = promise;
  try {
    await before;
    return await work();
  } finally {
    // The next goes on whatever this one did; its caller hears of it.
    resolve(null);
  }
};

/**
 * Stores package `key` of integrity `integrity` through `runner`'s
 * package builder: fetches its tarball, checks it, has the builder unpack
 * it into its blob, and keeps the blob as an artifact a row names. One
 * store at a time in an isolate: each holds a tarball and a blob. A
 * refusal is a `StoreRefusedError`.
 */
const storePackage = async (
  env: StoredEnv,
  runner: PlatformRunner,
  key: string,
  {
    name,
    version,
    integrity,
  }: { name: string; version: string; integrity: string }
): Promise<void> => {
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
  const pieces: Uint8Array[] = [];
  let received = 0;
  const write = (piece: unknown): void => {
    if (!(piece instanceof Uint8Array) || piece.byteLength > chunkBytes) {
      throw new TypeError("A piece of a stored package isn't in its shape.");
    }
    received += piece.byteLength;
    if (received > packageLimits.storedBytes) {
      throw new RangeError("The stored package is larger than one may be.");
    }
    pieces.push(piece);
  };
  const answer = packageStoreAnswerSchema.safeParse(
    await runner.run("package-builder", "store", [
      key,
      tarball.byteLength,
      inOrderReader([[key, tarball]]),
      write,
    ])
  );
  if (!answer.success) {
    throw new Error("The package builder answered a store in another shape.");
  }
  if (!answer.data.ok) {
    throw new StoreRefusedError(key, answer.data.refusals, answer.data.limit);
  }
  const { size, index } = answer.data;
  const blob = new Uint8Array(received);
  let at = 0;
  for (const piece of pieces.splice(0)) {
    blob.set(piece, at);
    at += piece.byteLength;
  }
  // What the builder says of its blob is checked like any input.
  const indexBytes = blob.subarray(index.at, index.at + index.length);
  if (
    size !== received ||
    index.at + index.length !== size ||
    toBase64(
      new Uint8Array(
        await crypto.subtle.digest("SHA-256", new Uint8Array(indexBytes))
      )
    ) !== index.sha256
  ) {
    throw new Error("The package builder's blob isn't what it said.");
  }
  const sha256 = await sha256HexOfBytes(blob);
  const seal = newSeal();
  await storeArtifacts(env, seal, [[sha256, blob]]);
  const inserted = await drizzle(env.DB)
    .insert(storedPackages)
    .values({
      integrity,
      sealId: seal,
      sha256,
      size,
      index,
      createdAt: new Date(),
    })
    .onConflictDoNothing()
    .returning({ integrity: storedPackages.integrity });
  // None inserted: another request stored it first, and its row names the
  // same bytes. This seal's references, which no row names, go with the
  // retention sweep (sealed-artifacts.ts).
  if (inserted.length === 0) {
    log.info("packages.stored_twice", { package: key });
  }
};

/**
 * Each package of `lock` as stored, by `name@version`, storing those that
 * aren't yet, one at a time, for `whose`: what a build of the lock reads.
 * A version that can't be stored is a `StoreRefusedError`.
 */
export const storedPackagesOf = async (
  env: StoredEnv,
  whose: string,
  lock: GraspLock
): Promise<Map<string, Stored>> => {
  const locked = Object.entries(lock.packages).toSorted(([a], [b]) =>
    a < b ? -1 : 1
  );
  let stored = await storedOf(
    env,
    locked.map(([, { integrity }]) => integrity)
  );
  const missing = locked.filter(([, { integrity }]) => !stored.has(integrity));
  // One builder for every store of the call: no esbuild runs, and each
  // store's tarball and blob are let go before the next.
  const runner = missing.length === 0 ? undefined : platformRunner(env, whose);
  for (const [key, version] of missing) {
    if (runner !== undefined) {
      // oxlint-disable-next-line no-await-in-loop -- one store at a time: each holds a tarball and a blob
      await oneAtATime(async () => {
        await storePackage(env, runner, key, version);
      });
    }
  }
  if (missing.length > 0) {
    stored = await storedOf(
      env,
      locked.map(([, { integrity }]) => integrity)
    );
  }
  return new Map(
    locked.flatMap(([key, { integrity }]) => {
      const one = stored.get(integrity);
      if (one === undefined) {
        throw new Error(`${key} wasn't stored.`);
      }
      return [[key, one]];
    })
  );
};

/**
 * Drops the rows of `keys` of `lock`, read back other than stored: the
 * next build stores each again from its tarball. Their seals' references,
 * which no row names then, go with the retention sweep, and their
 * artifacts once nothing else names them (sealed-artifacts.ts).
 */
export const forgetStored = async (
  env: StoredEnv,
  lock: GraspLock,
  keys: readonly string[]
): Promise<void> => {
  const integrities = keys.flatMap((key) => {
    const integrity = lock.packages[key]?.integrity;
    return integrity === undefined ? [] : [integrity];
  });
  await drizzle(env.DB)
    .delete(storedPackages)
    .where(inList(storedPackages.integrity, integrities));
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

/** What a build's reads read storage through: ranges of objects, as R2 answers them. */
export interface RangeReads {
  get: (
    key: string,
    options: { range: { offset: number; length: number } }
  ) => Promise<{ arrayBuffer: () => Promise<ArrayBuffer> } | null>;
}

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
      const object = await files.get(
        artifactKey(blob.sha256, blob.generation),
        { range: { offset: from, length: to - from } }
      );
      const bytes =
        object === null
          ? undefined
          : new Uint8Array(await object.arrayBuffer());
      if (bytes?.byteLength !== to - from) {
        throw new Error(`${key} isn't stored whole.`);
      }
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
