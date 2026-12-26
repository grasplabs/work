/**
 * Imports the releases CI publishes to R2 (scripts/release/upload-release.ts)
 * into the deployer's database: as soon as R2 tells the deployer a manifest was
 * written (its event notification, through the deployer's queue), and on the
 * deployer's cron every minute, which catches whatever the queue doesn't
 * bring (src/index.ts). Each run is the same import, and reads what the
 * bucket holds, never what told it to run. One runs at a time: the deployer
 * holds the `releases` lease around it (src/db/lease.ts).
 *
 * CI writes a release's blobs and its proofs first and its manifest,
 * `releases/<id>/manifest.json`, last, so a release is listed only once its
 * manifest exists. A new one is checked against its manifest, then
 * recorded with its audit event:
 *
 * - its proofs, before anything else is read: GitHub's word that CI
 *   published this very manifest from main and, in production, that a
 *   second person approved its promotion (src/releases/proof.ts). So
 *   whoever can write the bucket, and nothing else, can't get a release
 *   imported;
 * - its manifest: its id the one its key names, every blob at its content
 *   address, every static file it indexes one a Worker serves (`blobsOf`);
 * - each blob the newest imported release checked the same way (the same
 *   key, size and, for a static file, extension: `checksOf`), most of a
 *   release, as a merge changes a few files: not read again. Blobs are content-addressed, that release's import read
 *   and hashed it (or found it so checked by the release before it), and
 *   the deployer keeps every release's blobs for good. Its head says
 *   it's still there, at its size, and, for a module or migration, with
 *   the SHA-256 R2 checked as CI stored it (`storedBlobProblem`);
 * - each other blob: read whole and hashed, as CI hashed it (`checkBlob`);
 * - its model files, about 100 MB and never read whole here: by their
 *   heads, there, at their size, with the SHA-256 R2 computed when CI
 *   stored them.
 *
 * So a release imports only with every blob there at its size, every blob
 * new to it hashed, and every module and migration at its SHA-256 where R2
 * kept one. What the import doesn't see is a blob an earlier import
 * checked that has since been rewritten with other bytes of the same size
 * and, for a module or migration, without a SHA-256. The deploy stops
 * that before it serves: it hashes every module, migration and static
 * file as it reads them from the bucket (src/deploy/release.ts), and each
 * model file as it streams (src/deploy/model-files.ts). The proofs bind
 * the manifest; the manifest binds every blob.
 *
 * A request R2 fails is tried again, after a short wait, a few times. A run
 * makes at most {@link MAX_REQUESTS_PER_RUN} requests and tries at most
 * {@link MAX_RELEASES_PER_RUN} releases. How many of a release's blobs, in
 * its manifest's order, are checked is recorded a batch at a time, for
 * that manifest's sha256 (`releaseImportProgress`), so a release a run
 * doesn't finish, fails, or dies in goes on from there.
 *
 * Each attempt at a release is counted as it starts, and the next waits
 * for a time that doubles with each one, so a release that doesn't verify,
 * or that a run dies in, costs a few reads a day and never holds up the
 * releases after or before it. One that doesn't verify is audited, and
 * staff are alerted once (src/alerts/alert.ts): with its refusal's code
 * where the import refused it (src/releases/import-refusals.ts), else with
 * the error's message, and when it's tried next. One refused for a reason
 * no retry passes (`refusedForGood`) is refused for good: its failure
 * marked so, for the write of its manifest it read (R2's version of it),
 * audited and alerted once more, all at once, and never tried again while
 * the bucket holds that write. A manifest written again in its place is
 * new: tried afresh.
 *
 * Idempotent: an imported release is skipped, and one imported by a run
 * that overlapped this one is recorded, and audited, once, with nothing
 * of the other run's attempt left behind.
 */

import { toHex } from "@grasp-os/shared/encoding";
import { errorFields, log } from "@grasp-os/shared/log";
import { mapConcurrently } from "@grasp-os/shared/map-concurrently";
import {
  blobSize,
  blobsOf,
  checkBlob,
  checksOf,
  manifestKey,
  proofKey,
  MAX_BLOBS_PER_RELEASE,
  MAX_MANIFEST_BYTES,
  releaseManifestSchema,
  sha256OfBytes,
  storedBlobProblem,
  storedModelFileProblem,
} from "@grasp-os/shared/release";
import type {
  Bytes,
  ReleaseBlob,
  ReleaseManifest,
  ReleaseProofKind,
} from "@grasp-os/shared/release";
import {
  compareReleaseIds,
  releaseIdSchema,
} from "@grasp-os/shared/release-id";
import { and, desc, eq, isNull, sql } from "drizzle-orm";

import { alert, alertStatements } from "../alerts/alert.ts";
import { switchedOn } from "../alerts/channels.ts";
import { actIfChanged } from "../db/act.ts";
import type { AdminDatabase } from "../db/act.ts";
import {
  auditEvents,
  releaseImportFailures,
  releaseImportProgress,
  releases,
} from "../db/schema.ts";
import { heldManifest } from "../deploy/release.ts";
import { toEdge } from "../rollout/channels.ts";
import {
  ImportRefusedError,
  MAX_BLOB_BYTES,
  reasonOf,
  refusedForGood,
  RETRY_DELAYS_MS,
} from "./import-refusals.ts";
import type { FinalImportRefusal, ImportRefusal } from "./import-refusals.ts";
import { checkProof, githubKeysOnce, proofsNeeded } from "./proof.ts";

/**
 * The releases bucket, as the import uses it: reading only, so the import
 * can't write to it. CI is the only writer; a release never changes once
 * published.
 */
export type ReleaseStore = Pick<R2Bucket, "get" | "list">;

/** The releases bucket as the import reads it: its objects' heads too. */
export type ImportStore = ReleaseStore & Pick<R2Bucket, "head">;

const RELEASES_PREFIX = "releases/";

/**
 * Most releases one run tries, imported, failed or deferred alike. Every
 * merge is a release, so a run normally finds one or none; this bounds the
 * first run, or one after an outage, and however many broken releases are
 * due at once: each costs at most about 13 D1 statements (its attempt,
 * its progress a batch at a time, its record or its failure), so a run
 * makes at most about 130 besides its R2 requests.
 * The rest follow on the next runs.
 */
export const MAX_RELEASES_PER_RUN = 10;

/**
 * Most requests to R2 a run makes, heads, reads and their retries alike.
 * Every call to R2 or D1 is a subrequest, and the Workers Paid plan allows
 * 10,000 an invocation by default, which the deployer keeps (no `limits` of
 * subrequests in its wrangler.jsonc; "Subrequests" at
 * developers.cloudflare.com/workers/platform/limits/, read 27 Nov 2026).
 * The import takes half: the rest is for its D1 statements (bounded by
 * {@link MAX_RELEASES_PER_RUN}), its listing (a page per 1,000 releases),
 * GitHub's keys (a fetch a run), and, on the cron, the reconciling and
 * provisioning that share the invocation. A release built from main today
 * (1,163 blobs and 3 model files) costs 1,167, and its proofs one or two
 * more, so a run imports four; a release it doesn't finish goes on next
 * run from where it got.
 */
export const MAX_REQUESTS_PER_RUN = 5000;

/**
 * Requests in flight at once. A Worker has at most six waiting for their
 * response headers, and the rest only queue ("Simultaneous open
 * connections" on the limits page above).
 */
const REQUESTS_AT_ONCE = 6;

/**
 * Bytes of blobs read whole at once, a blob larger than this read alone:
 * hashing a static file holds its base64 too (a third more), so what's
 * read stays well inside the Worker's 128 MB.
 */
const READ_BYTES_AT_ONCE = MAX_BLOB_BYTES;

/**
 * Blobs checked a batch at a time, in the manifest's order: each batch's
 * progress is recorded as it checks out, so a run that dies goes on from
 * the last batch.
 */
const BATCH = 250;

/**
 * The wait after a release's first attempt that didn't import it: the
 * next cron run, a minute later, a little under so that a run starting a
 * moment early still tries.
 */
const FIRST_RETRY_MS = 50 * 1000;
/** The longest wait between attempts. */
const MAX_RETRY_MS = 24 * 60 * 60 * 1000;

/**
 * Largest proof read: a GitHub token is a few kilobytes; anything far
 * larger isn't one, and isn't read.
 */
const MAX_PROOF_BYTES = 16 * 1024;

/** The proofs a run asks of each release, and GitHub's keys, fetched once a run needs them. */
interface Proofs {
  needed: readonly ReleaseProofKind[];
  keys: ReturnType<typeof githubKeysOnce>;
}

/** What one run did, by release id. */
export interface ImportResult {
  imported: string[];
  /** Published, but didn't verify: tried again after a wait. */
  failed: string[];
  /** Published, but didn't verify for a reason no retry passes: never tried again. */
  refused: string[];
}

/**
 * Which write of every release's manifest `store` holds, by release id:
 * R2's version of it, new at every write, whatever its bytes. Its objects
 * under `releases/`, which holds nothing but manifests: a page per 1,000
 * releases, as a listing by release took.
 */
const publishedManifests = async (
  store: ReleaseStore
): Promise<Map<string, string>> => {
  const versions = new Map<string, string>();
  let cursor: string | undefined;
  do {
    // oxlint-disable-next-line no-await-in-loop -- each page names the next
    const page = await store.list({
      prefix: RELEASES_PREFIX,
      ...(cursor === undefined ? {} : { cursor }),
    });
    for (const object of page.objects) {
      const id = object.key.slice(
        RELEASES_PREFIX.length,
        object.key.lastIndexOf("/")
      );
      if (
        manifestKey(id) === object.key &&
        releaseIdSchema.safeParse(id).success
      ) {
        versions.set(id, object.version);
      }
    }
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor !== undefined);
  return versions;
};

/** Newest first, by id (`compareReleaseIds`): local builds last. */
const newestFirst = (a: string, b: string): number => compareReleaseIds(b, a);

/** The run's requests are spent: what it was checking goes on next run. */
class RequestsSpentError extends Error {
  constructor() {
    super("The run's requests to R2 are spent");
    this.name = "RequestsSpentError";
  }
}

/** `error` as an Error, whatever was thrown. */
const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

/**
 * `error` as the import's refusal `code`, unless it's a buffer the Worker
 * couldn't allocate (a `RangeError`): no fault of the release's, so it's
 * told by its own message and tried again at the release's next attempt,
 * as any failure the import doesn't name.
 */
const refusal = (code: ImportRefusal, error: unknown): Error =>
  error instanceof RangeError
    ? error
    : new ImportRefusedError(code, asError(error).message);

/** What R2 reports of an object: its size and the SHA-256 (hex) it kept, if any. */
interface StoredObject {
  size: number;
  sha256?: string;
}

/**
 * Reads from `store` within the run's requests ({@link MAX_REQUESTS_PER_RUN}),
 * each request R2 fails tried again after a wait (`RETRY_DELAYS_MS`), and
 * refused as `storage_read_failed` once those are spent.
 */
const readerOf = (store: ImportStore) => {
  let left = MAX_REQUESTS_PER_RUN;
  const request = async <T>(
    send: () => Promise<T>,
    key: string
  ): Promise<T> => {
    for (let attempt = 0; ; attempt += 1) {
      if (left <= 0) {
        throw new RequestsSpentError();
      }
      left -= 1;
      try {
        // oxlint-disable-next-line no-await-in-loop -- tries in turn
        return await send();
      } catch (error) {
        // A buffer the Worker couldn't allocate is no fault of R2's.
        if (error instanceof RangeError) {
          throw error;
        }
        const wait = RETRY_DELAYS_MS[attempt];
        if (wait === undefined) {
          throw new ImportRefusedError(
            "storage_read_failed",
            `${key}: ${asError(error).message}`
          );
        }
        log.warn("release.import_retry", { key, ...errorFields(error) });
        // oxlint-disable-next-line no-await-in-loop -- waits between tries
        await scheduler.wait(wait);
      }
    }
  };
  return {
    /** Whether the run has requests left. */
    spent: (): boolean => left <= 0,

    /** What R2 reports of the object at `key`, or null when there's none. */
    head: async (key: string): Promise<StoredObject | null> => {
      const head = await request(async () => await store.head(key), key);
      if (head === null) {
        return null;
      }
      const { sha256 } = head.checksums;
      return {
        size: head.size,
        ...(sha256 === undefined
          ? {}
          : { sha256: toHex(new Uint8Array(sha256)) }),
      };
    },

    /**
     * The object at `key`, or undefined when there's none. Refuses one
     * whose size fails `sizeOk` before reading its body, as `wrongSize`.
     * Which write of the object it got (R2's version of it) goes to
     * `seen`, if given, whatever comes of it.
     */
    read: async (
      key: string,
      sizeOk: (size: number) => boolean,
      expected: string,
      wrongSize: ImportRefusal,
      seen?: { version?: string }
    ): Promise<Bytes | undefined> => {
      // Only what R2 fails is tried again, never a size that's wrong.
      const read = await request(async () => {
        const object = await store.get(key);
        if (object === null) {
          return null;
        }
        if (seen !== undefined) {
          seen.version = object.version;
        }
        if (!sizeOk(object.size)) {
          await object.body.cancel();
          return { size: object.size };
        }
        return { bytes: new Uint8Array(await object.arrayBuffer()) };
      }, key);
      if (read === null) {
        return undefined;
      }
      if (!("bytes" in read)) {
        throw new ImportRefusedError(
          wrongSize,
          `${key} is ${read.size} bytes; expected ${expected}`
        );
      }
      return read.bytes;
    },
  };
};

type Reader = ReturnType<typeof readerOf>;

/**
 * Runs the tasks it's given while those running weigh at most `capacity`
 * together, the others in the order they came as weight frees up; a task
 * heavier than that alone.
 */
const gate = (capacity: number) => {
  let free = capacity;
  const waiting: { weight: number; wake: () => void }[] = [];
  return async <T>(bytes: number, task: () => Promise<T>): Promise<T> => {
    const weight = Math.min(bytes, capacity);
    if (waiting.length === 0 && weight <= free) {
      free -= weight;
    } else {
      const { promise, resolve } = Promise.withResolvers<boolean>();
      waiting.push({
        weight,
        wake: () => {
          resolve(true);
        },
      });
      await promise;
    }
    try {
      return await task();
    } finally {
      free += weight;
      // The tasks waiting go in turn, as long as the next one fits.
      let [next] = waiting;
      while (next !== undefined && next.weight <= free) {
        waiting.shift();
        free -= next.weight;
        next.wake();
        [next] = waiting;
      }
    }
  };
};

/**
 * The manifest at `id`'s key, checked to be release `id`'s: strict UTF-8,
 * a byte-order mark kept (and refused by the JSON parser).
 */
const parseManifest = (id: string, bytes: Bytes): ReleaseManifest => {
  let manifest: ReleaseManifest;
  try {
    const text = new TextDecoder("utf-8", {
      fatal: true,
      ignoreBOM: true,
    }).decode(bytes);
    manifest = releaseManifestSchema.parse(JSON.parse(text));
  } catch (error) {
    throw refusal("manifest_unreadable", error);
  }
  if (manifest.releaseId !== id) {
    throw new ImportRefusedError(
      "manifest_other_release",
      `The manifest at ${manifestKey(id)} names release ${manifest.releaseId}`
    );
  }
  return manifest;
};

/**
 * What the newest imported release checked of each of its blobs
 * (`checksOf`), by key: a release shares most of its blobs with the one
 * before it. Its import read and hashed each, or found it checked the
 * same way by the release before it, and so on back. Its manifest is read
 * from the bucket, held to the SHA-256 its import recorded. Nothing when
 * no release is imported, or its manifest is gone, changed or no longer
 * parses as the deployer's (another manifest version): then every blob is
 * read.
 */
const checkedBefore = async (
  reader: Reader,
  db: AdminDatabase
): Promise<Map<string, ReadonlySet<string>>> => {
  const [newest] = await db
    .select({ id: releases.id, manifestSha256: releases.manifestSha256 })
    .from(releases)
    .orderBy(desc(releases.importedAt))
    .limit(1);
  if (newest === undefined) {
    return new Map();
  }
  let bytes: Bytes | undefined;
  try {
    bytes = await reader.read(
      manifestKey(newest.id),
      (size) => size <= MAX_MANIFEST_BYTES,
      `at most ${MAX_MANIFEST_BYTES}`,
      "manifest_too_large"
    );
  } catch (error) {
    // Replaced by one larger than any manifest: changed, so nothing.
    if (
      error instanceof ImportRefusedError &&
      error.code === "manifest_too_large"
    ) {
      return new Map();
    }
    throw error;
  }
  const manifest =
    bytes === undefined
      ? undefined
      : await heldManifest(bytes, newest.manifestSha256);
  if (manifest === undefined) {
    return new Map();
  }
  return new Map(
    blobsOf(manifest).map((blob) => [blob.key, new Set(checksOf(blob))])
  );
};

/**
 * Checks `blobs` against the manifest, in its order: one whose checks are
 * all among those `before` holds of its key by its head, any other read
 * whole. Returns, once every check it started has settled, how many of
 * them, from the first, checked out, and, when one didn't, why.
 */
const checkBlobs = async (
  reader: Reader,
  blobs: readonly ReleaseBlob[],
  before: ReadonlyMap<string, ReadonlySet<string>>
): Promise<{ checked: number; error?: Error }> => {
  const done = blobs.map(() => false);
  const started: Promise<void>[] = [];
  // Set once one fails: a read still waiting for its turn isn't made.
  let stopped = false;
  const whole = gate(READ_BYTES_AT_ONCE);
  const checkOne = async ([index, blob]: [number, ReleaseBlob]) => {
    const checked = before.get(blob.key);
    if (checksOf(blob).every((check) => checked?.has(check) === true)) {
      const problem = storedBlobProblem(blob, await reader.head(blob.key));
      if (problem !== undefined) {
        throw new ImportRefusedError("blob_mismatch", `${blob.key} ${problem}`);
      }
    } else {
      const size = blobSize(blob);
      await whole(size, async () => {
        if (stopped) {
          throw new Error(`${blob.key} wasn't read: another blob failed`);
        }
        const bytes = await reader.read(
          blob.key,
          (actual) => actual === size,
          String(size),
          "blob_mismatch"
        );
        try {
          await checkBlob(blob, bytes);
        } catch (error) {
          // Hashing a static file encodes it again (base64): a buffer
          // that encoding couldn't allocate is no fault of the file's.
          throw refusal("blob_mismatch", error);
        }
      });
    }
    done[index] = true;
  };
  try {
    await mapConcurrently(
      [...blobs.entries()],
      REQUESTS_AT_ONCE,
      async (entry) => {
        const check = checkOne(entry);
        started.push(check);
        await check;
      }
    );
    return { checked: blobs.length };
  } catch (error) {
    stopped = true;
    // The run goes on only once nothing of this release is still read.
    await Promise.allSettled(started);
    return { checked: done.indexOf(false), error: asError(error) };
  }
};

/**
 * Throws unless the bucket holds each model file `manifest` names at its
 * size, stored with its SHA-256: R2 computes and checks that when CI
 * stores it (scripts/release/upload-release.ts), so its head says what
 * the bytes are without this reading them. One stored without it is
 * refused, not read.
 */
const checkModelFiles = async (
  reader: Reader,
  manifest: ReleaseManifest
): Promise<void> => {
  // Different names can share a content address. Read each head once per
  // attempt, but check every reference against it.
  const heads = new Map<string, StoredObject | null>();
  for (const file of manifest.modelFiles) {
    let head = heads.get(file.r2Key);
    if (head === undefined) {
      // oxlint-disable-next-line no-await-in-loop -- a few files
      head = await reader.head(file.r2Key);
      heads.set(file.r2Key, head);
    }
    const problem = storedModelFileProblem(file, head);
    if (problem !== undefined) {
      throw new ImportRefusedError(
        "blob_mismatch",
        `${file.r2Key} (${file.name}) ${problem}`
      );
    }
  }
};

/** How many of release `id`'s blobs an earlier attempt checked, for this very manifest. */
const resumeAt = async (
  db: AdminDatabase,
  id: string,
  manifestSha256: string
): Promise<number> => {
  const [progress] = await db
    .select()
    .from(releaseImportProgress)
    .where(eq(releaseImportProgress.releaseId, id));
  // Another manifest (a broken upload put right) is checked from its start.
  return progress?.manifestSha256 === manifestSha256
    ? progress.verifiedBlobs
    : 0;
};

/** SQL: release `id` isn't imported, so nothing of its import is left once it is. */
const notImported = (id: string) =>
  sql`NOT EXISTS (SELECT 1 FROM ${releases} WHERE ${releases.id} = ${id})`;

/**
 * Records that the first `verifiedBlobs` of release `id`'s blobs checked
 * out, unless it's imported (by a run that overlapped this one).
 */
const recordChecked = async (
  db: AdminDatabase,
  id: string,
  manifestSha256: string,
  verifiedBlobs: number
): Promise<void> => {
  const updatedAt = new Date();
  await db
    .insert(releaseImportProgress)
    .select(
      sql`SELECT ${id}, ${manifestSha256}, ${verifiedBlobs}, ${updatedAt.getTime()} WHERE ${notImported(id)}`
    )
    .onConflictDoUpdate({
      target: releaseImportProgress.releaseId,
      set: { manifestSha256, verifiedBlobs, updatedAt },
    });
};

/**
 * Throws unless the bucket holds each proof `proofs` needs of the manifest
 * whose SHA-256 is `manifestSha256`, and each holds (src/releases/proof.ts).
 */
const checkProofs = async (
  reader: Reader,
  proofs: Proofs,
  manifest: ReleaseManifest,
  manifestSha256: string
): Promise<void> => {
  for (const kind of proofs.needed) {
    const key = proofKey(manifestSha256, kind);
    // oxlint-disable-next-line no-await-in-loop -- one or two proofs
    const bytes = await reader.read(
      key,
      (size) => size <= MAX_PROOF_BYTES,
      `at most ${MAX_PROOF_BYTES}`,
      "proof_invalid"
    );
    if (bytes === undefined) {
      throw new ImportRefusedError("proof_missing", `${key} is missing`);
    }
    let token: string;
    try {
      token = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    } catch (error) {
      throw refusal("proof_invalid", error);
    }
    // oxlint-disable-next-line no-await-in-loop -- one or two proofs
    await checkProof(
      token,
      kind,
      { manifestSha256, commit: manifest.commit },
      // oxlint-disable-next-line no-await-in-loop -- fetched once a run
      await proofs.keys()
    );
  }
};

/**
 * Verifies release `id` and records it: `absent` when it has no manifest
 * (yet), `deferred` when the run's requests ran out first, the blobs
 * checked so far recorded for the next run. Throws when it doesn't verify,
 * the blobs checked before the one that didn't recorded for its next
 * attempt.
 */
const importRelease = async (
  reader: Reader,
  db: AdminDatabase,
  proofs: Proofs,
  id: string,
  judged: { version?: string }
): Promise<"imported" | "absent" | "deferred"> => {
  const manifestBytes = await reader.read(
    manifestKey(id),
    (size) => size <= MAX_MANIFEST_BYTES,
    `at most ${MAX_MANIFEST_BYTES}`,
    "manifest_too_large",
    judged
  );
  if (manifestBytes === undefined) {
    return "absent";
  }
  const manifest = parseManifest(id, manifestBytes);
  const manifestSha256 = await sha256OfBytes(manifestBytes);
  await checkProofs(reader, proofs, manifest, manifestSha256);
  const blobs = blobsOf(manifest);
  if (blobs.length > MAX_BLOBS_PER_RELEASE) {
    throw new ImportRefusedError(
      "too_many_blobs",
      `Release ${id} names ${blobs.length} blobs; at most ${MAX_BLOBS_PER_RELEASE} are read`
    );
  }
  const oversized = blobs.find((blob) => blobSize(blob) > MAX_BLOB_BYTES);
  if (oversized !== undefined) {
    throw new ImportRefusedError(
      "blob_too_large",
      `${oversized.key} is ${blobSize(oversized)} bytes; at most ${MAX_BLOB_BYTES} are read`
    );
  }
  const start = await resumeAt(db, id, manifestSha256);
  // When only model files remain, nothing uses the previous manifest.
  const before =
    start < blobs.length
      ? await checkedBefore(reader, db)
      : new Map<string, ReadonlySet<string>>();
  let failure: Error | undefined;
  for (
    let at = start;
    at < blobs.length && failure === undefined;
    at += BATCH
  ) {
    // oxlint-disable-next-line no-await-in-loop -- a batch at a time
    const { checked, error } = await checkBlobs(
      reader,
      blobs.slice(at, at + BATCH),
      before
    );
    if (checked > 0) {
      // oxlint-disable-next-line no-await-in-loop -- a batch at a time
      await recordChecked(db, id, manifestSha256, at + checked);
    }
    failure = error;
  }
  if (failure === undefined) {
    try {
      await checkModelFiles(reader, manifest);
    } catch (modelError) {
      failure = asError(modelError);
    }
  }
  if (failure instanceof RequestsSpentError) {
    return "deferred";
  }
  if (failure !== undefined) {
    throw failure;
  }
  await actIfChanged(
    db,
    "system",
    db
      .insert(releases)
      .values({
        id,
        commitSha: manifest.commit,
        notes: manifest.notes,
        manifestSha256,
        builtAt: new Date(manifest.createdAt),
        importedAt: new Date(),
      })
      .onConflictDoNothing(),
    {
      action: "release.import",
      target: id,
      detail: {
        commit: manifest.commit,
        manifestSha256,
      },
    },
    // Edge takes it in the same batch: a run that dies after saving it
    // never leaves it saved, and so skipped from then on, but off Edge.
    toEdge(db, id)
  );
  // Told only if its import was told as failing (src/alerts/alert.ts):
  // right as it's saved, before the bookkeeping, which may fail.
  await alert(db, { kind: "imported", releaseId: id });
  // Bookkeeping only: the import itself is what's audited.
  await db.batch([
    db
      .delete(releaseImportFailures)
      .where(eq(releaseImportFailures.releaseId, id)),
    db
      .delete(releaseImportProgress)
      .where(eq(releaseImportProgress.releaseId, id)),
  ]);
  return "imported";
};

/** Past this many doublings the wait is at its longest anyway. */
const MAX_DOUBLINGS = 20;

/**
 * Counts an attempt at release `id` and when the next is due, and returns
 * its number and that time; undefined when it's imported, or refused for
 * good for the manifest this run listed, `listed` (by a run since
 * this one read what's due), which it leaves as it is. A refusal of
 * another manifest, one written since in its place, it replaces: the
 * release is tried afresh, its first attempt. Before the attempt's heavy
 * work, so one a run dies in counts too. Gone once it's imported. The
 * count goes up in SQL, so runs that try the same release at once each
 * count.
 */
const recordAttempt = async (
  db: AdminDatabase,
  id: string,
  listed: string,
  now: Date
): Promise<{ attempts: number; nextAttemptAt: Date } | undefined> => {
  const at = now.getTime();
  const {
    attempts,
    nextAttemptAt,
    refused,
    manifestVersion: version,
  } = releaseImportFailures;
  const afresh = sql`${refused} IS NOT NULL`;
  // The wait after the nth attempt is FIRST_RETRY_MS * 2^(n - 1): in the
  // update, `attempts` is still the count before this one.
  const [attempt] = await db
    .insert(releaseImportFailures)
    .select(
      sql`SELECT ${id}, 1, ${at}, ${at + FIRST_RETRY_MS}, NULL, NULL WHERE ${notImported(id)}`
    )
    .onConflictDoUpdate({
      target: releaseImportFailures.releaseId,
      set: {
        attempts: sql`CASE WHEN ${afresh} THEN 1 ELSE ${attempts} + 1 END`,
        failedAt: now,
        nextAttemptAt: sql`CASE WHEN ${afresh} THEN ${at + FIRST_RETRY_MS} ELSE ${at} + min(${FIRST_RETRY_MS} * (1 << min(${attempts}, ${MAX_DOUBLINGS})), ${MAX_RETRY_MS}) END`,
        refused: null,
        manifestVersion: null,
      },
      setWhere: sql`${refused} IS NULL OR ${version} IS NOT ${listed}`,
    })
    .returning({ attempts, nextAttemptAt });
  return attempt;
};

/**
 * Takes back the attempt at release `id` a run's requests ran out in, as
 * it didn't fail: due again at once, and no wait added.
 */
const takeBackAttempt = async (
  db: AdminDatabase,
  id: string,
  now: Date
): Promise<void> => {
  const { attempts, releaseId } = releaseImportFailures;
  await db.batch([
    db
      .update(releaseImportFailures)
      .set({ attempts: sql`${attempts} - 1`, nextAttemptAt: now })
      .where(eq(releaseId, id)),
    db
      .delete(releaseImportFailures)
      .where(and(eq(releaseId, id), eq(attempts, 0))),
  ]);
};

/** Audits attempt `attempt` at release `id` as failed, unless it's imported: whether it did. */
const recordFailure = async (
  db: AdminDatabase,
  id: string,
  attempt: number,
  now: Date
): Promise<boolean> => {
  const audited = await db
    .insert(auditEvents)
    .select(
      sql`SELECT ${crypto.randomUUID()}, ${now.getTime()}, 'system', 'release.import_failed', NULL, ${id}, json_object('attempts', CAST(${attempt} AS INTEGER)) WHERE ${notImported(id)}`
    )
    .returning({ id: auditEvents.id });
  return audited.length > 0;
};

/**
 * Marks release `id` refused for good for `code` at attempt `attempt`, for
 * the manifest the attempt read (`judged`, which write of it), audits it and
 * alerts it (`message`, its error's), all at once, unless it's imported or
 * marked so already (by a run beside this one).
 */
const recordRefusal = async (
  db: AdminDatabase,
  id: string,
  what: {
    code: FinalImportRefusal;
    message: string;
    judged: { version?: string };
  },
  attempt: number,
  now: Date
): Promise<void> => {
  const { code, message, judged } = what;
  const { refused, releaseId } = releaseImportFailures;
  const audit = crypto.randomUUID();
  await db.batch([
    db
      .update(releaseImportFailures)
      // Every final refusal comes of a manifest read; without which write
      // it was, the next run's listing never matches it: tried afresh.
      .set({ refused: code, manifestVersion: judged.version ?? null })
      .where(and(eq(releaseId, id), isNull(refused), notImported(id))),
    // Only as the mark is made: the statement before changed its row.
    db
      .insert(auditEvents)
      .select(
        sql`SELECT ${audit}, ${now.getTime()}, 'system', 'release.import_refused', NULL, ${id}, json_object('code', ${code}, 'attempts', CAST(${attempt} AS INTEGER)) WHERE changes() > 0`
      ),
    ...alertStatements(
      db,
      { kind: "import_refused", releaseId: id, code, message },
      {
        channels: await switchedOn(db),
        now,
        when: sql`EXISTS (SELECT 1 FROM ${auditEvents} WHERE ${auditEvents.id} = ${audit})`,
      }
    ),
  ]);
};

/**
 * Imports the releases published to `store` that `db` doesn't hold yet,
 * each only with the proofs a deployer of `stage` needs (`proofsNeeded`),
 * newest first: until {@link MAX_RELEASES_PER_RUN} are tried or
 * {@link MAX_REQUESTS_PER_RUN} are spent, a release the requests ran out in
 * going on from there next run. A release tried before is passed over
 * until its next attempt is due; one refused for good, while the bucket
 * holds the manifest refused. One run at a time (src/index.ts holds the `releases` lease), though overlapping
 * runs still record and audit a release once.
 */
export const importReleases = async (
  store: ImportStore,
  db: AdminDatabase,
  stage: string,
  { now = new Date() }: { now?: Date } = {}
): Promise<ImportResult> => {
  const imported = await db.select({ id: releases.id }).from(releases);
  const known = new Set(imported.map((row) => row.id));
  const failed = await db.select().from(releaseImportFailures);
  const published = await publishedManifests(store);
  // A release refused for good is never due again while its manifest is
  // the one refused; one written since in its place is due at once.
  const due = new Map(
    failed.map((row) => {
      if (row.refused === null) {
        return [row.releaseId, row.nextAttemptAt.getTime()];
      }
      return [
        row.releaseId,
        published.get(row.releaseId) === row.manifestVersion ? Infinity : 0,
      ];
    })
  );
  const pending = [...published]
    .filter(([id]) => !known.has(id))
    .filter(([id]) => (due.get(id) ?? 0) <= now.getTime())
    .toSorted(([a], [b]) => newestFirst(a, b));

  const reader = readerOf(store);
  const proofs: Proofs = {
    needed: proofsNeeded(stage),
    keys: githubKeysOnce(),
  };
  const result: ImportResult = { imported: [], failed: [], refused: [] };
  /** Whether a release newer than `id` is imported, before this run or in it. */
  const newerImported = (id: string): boolean =>
    [...known, ...result.imported].some(
      (other) => compareReleaseIds(other, id) > 0
    );
  let read = 0;
  // One release at a time, to bound the blobs read at once.
  for (const [id, listed] of pending) {
    if (read >= MAX_RELEASES_PER_RUN || reader.spent()) {
      break;
    }
    read += 1;
    // Counted before anything heavy, so a run that dies in it still makes
    // the next attempt wait.
    // oxlint-disable-next-line no-await-in-loop -- one release at a time
    const attempt = await recordAttempt(db, id, listed, now);
    if (attempt === undefined) {
      // Imported, or refused for good, since this run read what's due.
      continue;
    }
    // Which write of its manifest this attempt reads, which a refusal names.
    const judged: { version?: string } = {};
    let outcome: Awaited<ReturnType<typeof importRelease>>;
    try {
      // oxlint-disable-next-line no-await-in-loop -- one release at a time
      outcome = await importRelease(reader, db, proofs, id, judged);
    } catch (error) {
      if (error instanceof RequestsSpentError) {
        // Spent at its manifest: nothing of it checked yet.
        read -= 1;
        // oxlint-disable-next-line no-await-in-loop -- once, as the run stops
        await takeBackAttempt(db, id, now);
        break;
      }
      const code = error instanceof ImportRefusedError ? error.code : undefined;
      if (code !== undefined && refusedForGood(code, newerImported(id))) {
        result.refused.push(id);
        log.error("release.import_refused", {
          releaseId: id,
          code,
          ...errorFields(error),
        });
        // oxlint-disable-next-line no-await-in-loop -- one release at a time
        await recordRefusal(
          db,
          id,
          { code, message: reasonOf(error), judged },
          attempt.attempts,
          now
        );
        continue;
      }
      result.failed.push(id);
      log.error("release.import_failed", {
        releaseId: id,
        code,
        ...errorFields(error),
      });
      // oxlint-disable-next-line no-await-in-loop -- one release at a time
      const audited = await recordFailure(db, id, attempt.attempts, now);
      // Told once, at its first failed attempt (src/alerts/alert.ts), and
      // only as the failure is audited: never for one imported meanwhile.
      if (audited) {
        // oxlint-disable-next-line no-await-in-loop -- one release at a time
        await alert(db, {
          kind: "import_failed",
          releaseId: id,
          ...(code === undefined ? {} : { code }),
          message: reasonOf(error),
          retryAt: attempt.nextAttemptAt.getTime(),
        });
      }
      continue;
    }
    if (outcome === "deferred") {
      // The requests ran out in its blobs: the next run goes on from there.
      // oxlint-disable-next-line no-await-in-loop -- once, as the run stops
      await takeBackAttempt(db, id, now);
      break;
    }
    if (outcome === "imported") {
      result.imported.push(id);
    }
  }
  return result;
};
