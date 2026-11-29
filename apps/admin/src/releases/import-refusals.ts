/**
 * Why the import (src/releases/import.ts) refuses a release, each by a
 * stable code thrown where it refuses (`ImportRefusedError`), and what an
 * alert says of each in a plain sentence (src/alerts/message.ts). Any
 * other failure is told by its message.
 */
import "@tanstack/react-start/server-only";
import {
  MAX_BLOBS_PER_RELEASE,
  MAX_MANIFEST_BYTES,
} from "@grasp-os/shared/release";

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

/** `bytes` in megabytes, as a person reads a size: "1.9 MB". */
const megabytes = (bytes: number): string =>
  `${Number((bytes / 1_000_000).toFixed(1))} MB`;

/** What each refusal means, in a sentence an alert carries. */
export const importRefusalWords: Readonly<Record<ImportRefusal, string>> = {
  manifest_too_large: `Its manifest is larger than the ${megabytes(MAX_MANIFEST_BYTES)} a manifest may be.`,
  manifest_unreadable:
    "Its manifest can't be read: it isn't valid, or it's in a newer format than this version of Grasp's admin reads.",
  manifest_other_release: "Its manifest names another release.",
  too_many_blobs: `It names more than the ${MAX_BLOBS_PER_RELEASE.toLocaleString("en")} files a release may have.`,
  blob_too_large: `One of its files is larger than the ${megabytes(MAX_BLOB_BYTES)} a file may be.`,
  blob_mismatch:
    "One of its files is missing, or isn't the size or checksum its manifest says: the upload may be incomplete.",
  storage_read_failed:
    "The release storage (R2) failed a read four times in a row.",
};
