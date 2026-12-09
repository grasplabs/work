/**
 * Why the import (src/releases/import.ts) refuses a release, each by a
 * stable code thrown where it refuses (`ImportRefusedError`), and what an
 * alert says of each in a plain sentence (src/alerts/message.ts). Any
 * other failure is told by its message.
 */
import {
  MAX_BLOBS_PER_RELEASE,
  MAX_MANIFEST_BYTES,
} from "@grasp-os/shared/release";
import { DrizzleQueryError } from "drizzle-orm";

/**
 * Largest blob a release may name: Cloudflare's limit on a static file,
 * 25 MiB ("Static Assets" at developers.cloudflare.com/workers/platform/
 * limits/); today's largest is about 14 MB (the compiler's WebAssembly).
 * A release naming a larger one fails before anything is read.
 */
export const MAX_BLOB_BYTES = 25 * 1024 * 1024;

export const importRefusals = [
  "manifest_too_large",
  "manifest_unreadable",
  "manifest_other_release",
  "proof_missing",
  "proof_invalid",
  "too_many_blobs",
  "blob_too_large",
  "blob_mismatch",
  "storage_read_failed",
] as const;
export type ImportRefusal = (typeof importRefusals)[number];

/** A release the import refuses, for the reason its code names. */
export class ImportRefusedError extends Error {
  readonly code: ImportRefusal;

  constructor(code: ImportRefusal, message: string) {
    super(message);
    this.name = "ImportRefusedError";
    this.code = code;
  }
}

/**
 * What an alert may say of `error`, a failure the import doesn't name:
 * the message of its innermost cause, so a failed query is told by the
 * database's own words, never by the query's: a Drizzle query error's
 * message is its SQL and parameters.
 */
export const reasonOf = (error: unknown): string => {
  let inner = error instanceof Error ? error : new Error(String(error));
  while (inner.cause instanceof Error) {
    inner = inner.cause;
  }
  return inner instanceof DrizzleQueryError
    ? "A query to the deployer's database failed."
    : inner.message;
};

/** `bytes` in megabytes, as a person reads a size: "1.9 MB". */
const megabytes = (bytes: number): string =>
  `${Number((bytes / 1_000_000).toFixed(1))} MB`;

/**
 * The waits before each retry of a request R2 failed (threw at): about
 * three seconds in all, then the release fails (`storage_read_failed`),
 * and goes on from there at its next attempt.
 */
export const RETRY_DELAYS_MS = [250, 1000, 2000] as const;

/** What a refusal no retry passes says next: a published release never changes, and holds up no other. */
const stuck = (fix: string): string =>
  `Trying again won't change this, as a published release never changes, and later releases still import. Someone needs to ${fix}.`;

/**
 * What an alert says of each refusal: `why`, in a sentence, and, for one
 * no retry passes, what someone needs to do (`stuck`): such a release is
 * refused for good (`refusedForGood`). One without passes by itself: a
 * read R2 failed, or an upload put right.
 */
export const importRefusalWords: Readonly<
  Record<ImportRefusal, { why: string; stuck?: string }>
> = {
  manifest_too_large: {
    why: `Its manifest is larger than the ${megabytes(MAX_MANIFEST_BYTES)} a manifest may be.`,
    stuck: stuck(
      "make the manifest smaller, or raise the import's limit, and publish a new release"
    ),
  },
  manifest_unreadable: {
    why: "Its manifest can't be read: it isn't valid, or it's in a newer format than this version of Grasp's admin reads.",
    // Said only once a newer release imported (`refusedForGood`).
    stuck: "A newer release has imported since, so nothing needs to be done.",
  },
  manifest_other_release: {
    why: "Its manifest names another release.",
    stuck: stuck("fix the build's release id and publish a new release"),
  },
  proof_missing: {
    why: "It has no proof from GitHub that Grasp's CI published it from main, or, in production, that a second person approved its promotion. It may not be Grasp's.",
    stuck: stuck(
      "find out who wrote it to the releases bucket; releases are published only by CI and the Promote release workflow"
    ),
  },
  proof_invalid: {
    why: "Its proof from GitHub doesn't hold: it isn't signed by GitHub, or it vouches for another release, repository, branch or workflow. It may not be Grasp's.",
    stuck: stuck(
      "find out who wrote it to the releases bucket; releases are published only by CI and the Promote release workflow"
    ),
  },
  too_many_blobs: {
    why: `It names more than the ${MAX_BLOBS_PER_RELEASE.toLocaleString("en")} files a release may have.`,
    stuck: stuck(
      "cut the build's files, or raise the import's limit, and publish a new release"
    ),
  },
  blob_too_large: {
    why: `One of its files is larger than the ${megabytes(MAX_BLOB_BYTES)} a file may be.`,
    stuck: stuck(
      "make that file smaller in the build and publish a new release"
    ),
  },
  blob_mismatch: {
    why: "One of its files is missing, or isn't the size or checksum its manifest says: the upload may be incomplete.",
  },
  storage_read_failed: {
    why: `The release storage (R2) failed a read ${RETRY_DELAYS_MS.length + 1} times in a row.`,
  },
};

/**
 * Whether a release refused for `code` is refused for good, never tried
 * again: one no retry passes (its words say what someone needs to do,
 * `stuck`), as a published release never changes. Except a manifest that
 * can't be read while no newer release (`newerImported`) is: it may be in
 * a newer format, which a later version of Grasp's admin reads.
 */
export const refusedForGood = (
  code: ImportRefusal,
  newerImported: boolean
): boolean =>
  importRefusalWords[code].stuck !== undefined &&
  (code !== "manifest_unreadable" || newerImported);
