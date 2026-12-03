/**
 * A release as a deploy reads it: the manifest the admin imported and
 * verified (src/releases/import.ts), read from the releases bucket where
 * CI wrote it and held to the SHA-256 its import recorded, and its blobs
 * from R2, each checked against the manifest again as it's read, so a
 * deploy runs exactly the bytes CI built even if the bucket changed since
 * the import.
 */
import "@tanstack/react-start/server-only";
import { coreConfigShape } from "@grasp-os/shared/deployment-config";
import { toHex } from "@grasp-os/shared/encoding";
import { log } from "@grasp-os/shared/log";
import {
  assetKey,
  encodeAsset,
  manifestKey,
  MAX_MANIFEST_BYTES,
  releaseManifestSchema,
  sha256OfBytes,
} from "@grasp-os/shared/release";
import type { Bytes, ReleaseManifest } from "@grasp-os/shared/release";
import { asc, eq, gt, sql } from "drizzle-orm";

import type { AdminDatabase } from "../db/act.ts";
import { releases } from "../db/schema.ts";
import { eachLimited } from "../live-reads.ts";
import type { ReleaseStore } from "../releases/import.ts";
import { DeployError, errorCode } from "./errors.ts";

/** A blob the manifest names by its SHA-256: a module or a migration. */
export interface BlobRef {
  name: string;
  sha256: string;
  size: number;
  r2Key: string;
}

/** A blob in R2 whose bytes aren't what the manifest says. */
const mismatch = (
  file: Pick<BlobRef, "name" | "r2Key">,
  what: string
): DeployError =>
  new DeployError(
    "release_blob_mismatch",
    `${file.r2Key} (${file.name}) ${what}`
  );

/** Where a release's manifest is read from: the releases bucket. */
export type ManifestStore = Pick<R2Bucket, "get">;

/**
 * The manifest `bytes` hold, when they're the ones its import recorded
 * (`sha256`) and still parse as this admin's; undefined otherwise. What
 * the import parsed, its hash matching, is JSON.
 */
export const heldManifest = async (
  bytes: Bytes,
  sha256: string
): Promise<ReleaseManifest | undefined> => {
  if ((await sha256OfBytes(bytes)) !== sha256) {
    return undefined;
  }
  const parsed = releaseManifestSchema.safeParse(
    JSON.parse(new TextDecoder().decode(bytes))
  );
  return parsed.success ? parsed.data : undefined;
};

/**
 * Release `release.id`'s manifest from `store`, held to the hash its
 * import recorded: one that's gone, larger than any manifest imports, or
 * changed since is refused (`release_blob_mismatch`), as a changed blob
 * is, its body never read past that size.
 */
export const storedManifest = async (
  store: ManifestStore,
  release: { id: string; manifestSha256: string }
): Promise<ReleaseManifest> => {
  const file = { name: "manifest", r2Key: manifestKey(release.id) };
  const object = await store.get(file.r2Key);
  if (object === null) {
    throw mismatch(file, "is missing from the release");
  }
  if (object.size > MAX_MANIFEST_BYTES) {
    await object.body.cancel();
    throw mismatch(file, "is larger than any manifest imports");
  }
  const manifest = await heldManifest(
    new Uint8Array(await object.arrayBuffer()),
    release.manifestSha256
  );
  if (manifest === undefined) {
    throw mismatch(file, "doesn't match its hash");
  }
  return manifest;
};

/** Whether release `id` is imported: its record alone, no manifest read. */
export const isImported = async (
  db: AdminDatabase,
  id: string
): Promise<boolean> =>
  (await db
    .select({ id: releases.id })
    .from(releases)
    .where(eq(releases.id, id))
    .get()) !== undefined;

/** Release `id`'s manifest, as imported; null when it isn't imported. */
export const importedManifest = async (
  db: AdminDatabase,
  store: ManifestStore,
  id: string
): Promise<ReleaseManifest | null> => {
  const row = await db
    .select({ manifestSha256: releases.manifestSha256 })
    .from(releases)
    .where(eq(releases.id, id))
    .get();
  return row === undefined
    ? null
    : await storedManifest(store, { id, manifestSha256: row.manifestSha256 });
};

/**
 * Whether release `id`'s core reads a newer shape of the config than this
 * admin writes (deployment-config.ts `coreConfigShape`): it waits for the
 * admin to be updated (`admin_older_than_release`, src/hosting/operation.ts).
 * False for none (`id` null), one not imported, or one whose manifest
 * can't be read: what waits on it is told by the operation that meets it.
 */
export const needsNewerAdmin = async (
  db: AdminDatabase,
  store: ManifestStore,
  id: string | null
): Promise<boolean> => {
  if (id === null) {
    return false;
  }
  try {
    const manifest = await importedManifest(db, store, id);
    return manifest !== null && manifest.coreConfigShape > coreConfigShape;
  } catch (error) {
    log.warn("release.manifest_unread", {
      releaseId: id,
      error: errorCode(error),
    });
    return false;
  }
};

/** How many manifests `importedAfter` reads at once. */
const manifestsAtOnce = 4;

/**
 * The manifests of the releases imported that were built after release
 * `id`, oldest first; none when it isn't imported.
 */
export const importedAfter = async (
  db: AdminDatabase,
  store: ManifestStore,
  id: string
): Promise<ReleaseManifest[]> => {
  const rows = await db
    .select({ id: releases.id, manifestSha256: releases.manifestSha256 })
    .from(releases)
    .where(
      gt(
        releases.builtAt,
        sql`(SELECT ${releases.builtAt} FROM ${releases} WHERE ${releases.id} = ${id})`
      )
    )
    .orderBy(asc(releases.builtAt), asc(releases.id));
  return await eachLimited(
    rows,
    manifestsAtOnce,
    async (row) => await storedManifest(store, row)
  );
};

/**
 * The blob `file` names, in `store`, its size checked against the
 * manifest before its body is read.
 */
const openSized = async (
  store: ReleaseStore,
  file: Omit<BlobRef, "sha256">
): Promise<R2ObjectBody> => {
  const object = await store.get(file.r2Key);
  if (object === null) {
    throw mismatch(file, "is missing from the release");
  }
  if (object.size !== file.size) {
    await object.body.cancel();
    throw mismatch(file, "doesn't match its size");
  }
  return object;
};

/** The bytes of the blob `file` names, read whole, its size checked. */
const readSized = async (
  store: ReleaseStore,
  file: Omit<BlobRef, "sha256">
): Promise<Bytes> => {
  const object = await openSized(store, file);
  return new Uint8Array(await object.arrayBuffer());
};

/**
 * A module's bytes as they're read from `store`, checked by size, and by
 * SHA-256 as they pass: the last chunk is held back until the hash
 * matches, so bytes that aren't what the manifest says never go out
 * whole; the stream errors instead.
 */
export const streamBlob = async (
  store: ReleaseStore,
  file: BlobRef
): Promise<ReadableStream<Uint8Array>> => {
  const { body } = await openSized(store, file);
  const digest = new crypto.DigestStream("SHA-256");
  const hashing = digest.getWriter();
  let held: Uint8Array | undefined;
  return body.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform: async (chunk, controller) => {
        await hashing.write(chunk);
        if (held !== undefined) {
          controller.enqueue(held);
        }
        held = chunk;
      },
      flush: async (controller) => {
        await hashing.close();
        if (toHex(new Uint8Array(await digest.digest)) !== file.sha256) {
          throw mismatch(file, "doesn't match its hash");
        }
        if (held !== undefined) {
          controller.enqueue(held);
        }
      },
    })
  );
};

/** A migration's bytes, checked by size and SHA-256. */
export const readBlob = async (
  store: ReleaseStore,
  file: BlobRef
): Promise<Bytes> => {
  const bytes = await readSized(store, file);
  if ((await sha256OfBytes(bytes)) !== file.sha256) {
    throw mismatch(file, "doesn't match its hash");
  }
  return bytes;
};

/**
 * A static file's contents as base64 (`encodeAsset`), the assets upload's
 * body, read from `store` and checked by size and by its content key
 * `key`: encoded once, for both.
 */
export const readAssetBase64 = async (
  store: ReleaseStore,
  file: { path: string; key: string; size: number }
): Promise<Bytes> => {
  const ref = { name: file.path, size: file.size, r2Key: assetKey(file.key) };
  const { key, base64 } = await encodeAsset(
    await readSized(store, ref),
    file.path
  );
  if (key !== file.key) {
    throw mismatch(ref, "doesn't match its hash");
  }
  return base64;
};
