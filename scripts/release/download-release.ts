/**
 * Fetches a published release from an R2 bucket into a release directory,
 * as build-release.ts lays one out, for upload-release.ts to publish to
 * another bucket: how Promote release (.github/workflows/promote-release.yml)
 * copies a release staging ran into production's bucket, byte for byte.
 *
 * The manifest is read first and every blob it names is checked against it
 * as it arrives (`verifyReleaseBlobs`), its model files by their SHA-256
 * too, so the release can be published to a bucket that lacks them; one
 * that is missing or doesn't match stops the download. The manifest is written as it is stored,
 * never re-encoded, so what's promoted is what staging published. So is
 * GitHub's proof that CI published it (`proofKey`, `ci`), which production's
 * deployer needs beside the promotion's own (upload-release.ts): a release
 * without one, published before releases carried proofs, isn't fetched.
 * Reads only.
 *
 * Env: R2_ENDPOINT, R2_BUCKET (the bucket to read), R2_ACCESS_KEY_ID,
 *      R2_SECRET_ACCESS_KEY
 * Usage: vp run release:download --release <id> --out <dir>
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";

import {
  manifestKey,
  proofKey,
  releaseManifestSchema,
  sha256OfBytes,
  verifyReleaseBlobs,
} from "@grasp-os/shared/release";
import type { Bytes } from "@grasp-os/shared/release";
import { releaseIdSchema } from "@grasp-os/shared/release-id";

import { REQUESTS_AT_ONCE, releasesBucketFromEnv } from "./bucket-lib.ts";
import { assertReleaseDir, clearReleaseDir } from "./manifest-lib.ts";

const HTTP_NOT_FOUND = 404;

const { values: args } = parseArgs({
  options: {
    release: { type: "string" },
    out: { type: "string" },
  },
});
if (args.release === undefined || args.out === undefined) {
  throw new Error("--release <id> and --out <dir> are required");
}
const releaseId = releaseIdSchema.parse(args.release);
const outDir = path.resolve(args.out);
// Before anything is read: a mistyped `--out` (the repo, a home directory)
// is refused here, never emptied once the manifest arrives.
assertReleaseDir(outDir);

const bucket = releasesBucketFromEnv();

/** The bytes at `key`, or undefined when the bucket holds nothing there. */
const read = async (key: string): Promise<Bytes | undefined> => {
  const response = await bucket.fetch(bucket.url(key));
  if (response.status === HTTP_NOT_FOUND) {
    return undefined;
  }
  if (!response.ok) {
    throw new Error(`GET ${key}: ${response.status}`);
  }
  return new Uint8Array(await response.arrayBuffer());
};

const write = (key: string, bytes: Uint8Array): void => {
  const file = path.join(outDir, key);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, bytes);
};

const manifestBytes = await read(manifestKey(releaseId));
if (manifestBytes === undefined) {
  throw new Error(`Release ${releaseId} isn't published in ${bucket.name}`);
}
const manifest = releaseManifestSchema.parse(
  JSON.parse(new TextDecoder().decode(manifestBytes))
);
if (manifest.releaseId !== releaseId) {
  throw new Error(
    `${manifestKey(releaseId)} is release ${manifest.releaseId}'s manifest`
  );
}

// CI's proof for exactly these bytes, by their hash: checked by
// production's deployer, carried here as stored.
const ciProof = proofKey(await sha256OfBytes(manifestBytes), "ci");
const proofBytes = await read(ciProof);
if (proofBytes === undefined) {
  throw new Error(
    `Release ${releaseId} has no proof that CI published it (${ciProof}): it was published before releases carried one. Promote a newer release.`
  );
}

// A release directory as build-release.ts writes one, its marker first, so
// a later download (or build) may replace it.
clearReleaseDir(outDir);
write(ciProof, proofBytes);
// Keys are content addresses under blobs/ by the time they're read:
// `verifyReleaseBlobs` refuses any other, so none names a path outside the
// release directory.
await verifyReleaseBlobs(
  manifest,
  async (key) => {
    const bytes = await read(key);
    if (bytes !== undefined) {
      write(key, bytes);
    }
    return bytes;
  },
  { concurrency: REQUESTS_AT_ONCE }
);
for (const file of manifest.modelFiles) {
  // oxlint-disable-next-line no-await-in-loop -- a few large files, one at a time
  const bytes = await read(file.r2Key);
  if (
    bytes?.byteLength !== file.size ||
    // oxlint-disable-next-line no-await-in-loop -- a few large files, one at a time
    (await sha256OfBytes(bytes)) !== file.sha256
  ) {
    throw new Error(
      `${file.r2Key} (${file.name}) is missing or doesn't match its hash`
    );
  }
  write(file.r2Key, bytes);
}
write("manifest.json", manifestBytes);
console.info(`Release ${releaseId} fetched from ${bucket.name} and verified`);
