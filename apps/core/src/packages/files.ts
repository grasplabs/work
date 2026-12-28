import { dependencyErrors } from "@grasp-os/shared/dependencies";
import { toHex } from "@grasp-os/shared/encoding";
import { errorFields, log } from "@grasp-os/shared/log";

// Where core keeps what the package builder made of an App's approved
// packages: each file of a build by the SHA-256 of its bytes, and each
// lock's types blob the same way, under `package-files/`. Core streams
// them there as the builder's answer comes (builder.ts), a piece at a
// time, never holding a whole file, and storage checks every byte
// against the SHA-256 the answer's manifest gave before it keeps it.
// A draft's frame loads them from here, as they are, each by core's MAC
// naming it for that frame (apps/pages/frame/modules.ts
// `packageFileResponse`), never copied; a release seals them into its
// artifacts (apps/versions/releases.ts), by stream, storage to storage, so a
// release never rests on what is kept here, and its published frame loads
// them from those. The clock sweeps what no build put for
// `packageFilesKeepMs` (apps/versions/builds.ts `sweepBuilds`).

/** Where the package builder's files are kept. */
export const packageFilesPrefix = "package-files/";

/** Where a file of a package build is kept, whatever its type: by the SHA-256 of its bytes. */
export const packageFileKey = (sha256: string): string =>
  `${packageFilesPrefix}${sha256}`;

/** Where a lock's types blob is kept: by the SHA-256 of its bytes. */
export const packageTypesBlobKey = (sha256: string): string =>
  `${packageFilesPrefix}${sha256}.types`;

/**
 * How long a package file is kept after it was last put: every answer of
 * the builder puts each of its files again, so a file of a build in use
 * is never older than its manifest.
 */
export const packageFilesKeepMs = 30 * 24 * 60 * 60 * 1000;

/**
 * How long a draft's frame staged on a build is trusted to load the
 * files here that it names, once staged (apps/pages/frame/staging.ts
 * `isFrameStaged`): past this, the build is made and staged again.
 */
export const packageFilesVouchMs = packageFilesKeepMs / 4;

/**
 * How old a manifest (or a types head) may be when it is used: half of
 * `packageFilesKeepMs`, as App modules are. Every file it names was put with
 * it, just before it was written (build.ts `writeCache`), so a frame staged
 * on it is trusted (`packageFilesVouchMs`) until the files are about three
 * quarters of their keep, and a frame
 * opened on it at the last moment it is trusted still loads them for
 * another `packageFilesVouchMs` before the sweep may take them. One older
 * is a miss, and the builder is asked again, which puts its files again.
 */
export const packageManifestMaxAgeMs = packageFilesKeepMs / 2;

/**
 * A package file missing where core keeps it, or not the bytes its
 * manifest names: whoever loads or seals it forgets the manifest that
 * names it (build.ts `forgetManifests`), so the next build asks the
 * builder again, which puts the file again.
 */
export class PackageFileGoneError extends Error {
  readonly sha256: string;
  /**
   * The keys of the manifests that name it, as the builds that read it read
   * them (apps/versions/builds.ts `WithManifest`).
   */
  readonly manifests: readonly (string | null)[];
  constructor(sha256: string, manifests: readonly (string | null)[] = []) {
    super(`Package file ${sha256} is gone, or not its bytes.`);
    this.name = "PackageFileGoneError";
    this.sha256 = sha256;
    this.manifests = manifests;
  }
}

/** Whether storage recorded `kept`'s bytes, as they were put, as those of SHA-256 `sha256`. */
export const hasSha256 = (
  kept: Pick<R2Object, "checksums">,
  sha256: string
): boolean =>
  kept.checksums.sha256 !== undefined &&
  toHex(new Uint8Array(kept.checksums.sha256)) === sha256;

/**
 * Streams package file `sha256` of `size` bytes from where core keeps it
 * (`packageFileKey`) to `key`: storage to storage, a piece at a time,
 * and checked by storage against `sha256` as it is put.
 * `PackageFileGoneError` where the file is missing, of another size, or
 * not those bytes, as storage recorded them or as they streamed (deleted
 * then, where core keeps it, so the builder puts it again; logged).
 */
export const copyPackageFile = async (
  env: { FILES: Pick<R2Bucket, "get" | "put" | "delete"> },
  { sha256, size }: { readonly sha256: string; readonly size: number },
  key: string
): Promise<void> => {
  const from = packageFileKey(sha256);
  const kept = await env.FILES.get(from);
  if (kept === null) {
    log.error("packages.file_missing", { sha256 });
    throw new PackageFileGoneError(sha256);
  }
  if (kept.size !== size || !hasSha256(kept, sha256)) {
    await kept.body.cancel();
    log.error("packages.file_corrupt", { sha256, bytes: kept.size });
    await env.FILES.delete(from);
    throw new PackageFileGoneError(sha256);
  }
  const body = new FixedLengthStream(size);
  // Its bytes hashed as they stream, so a refusal of the put tells a
  // file that isn't its bytes from storage failing now.
  const digest = new crypto.DigestStream("SHA-256");
  const hashed = digest.getWriter();
  const hashing = new TransformStream<Uint8Array, Uint8Array>({
    transform: async (chunk, controller) => {
      await hashed.write(chunk);
      controller.enqueue(chunk);
    },
    flush: async () => {
      await hashed.close();
    },
  });
  const [piped, put] = await Promise.allSettled([
    kept.body.pipeThrough(hashing).pipeTo(body.writable),
    env.FILES.put(key, body.readable, { sha256 }),
  ]);
  if (put.status === "rejected" || piped.status === "rejected") {
    if (
      piped.status === "fulfilled" &&
      toHex(new Uint8Array(await digest.digest)) !== sha256
    ) {
      // Recorded as its bytes, streamed as others: gone, as a missing
      // one is, and deleted where core keeps it.
      log.error("packages.file_corrupt", { sha256, bytes: kept.size });
      await env.FILES.delete(from);
      throw new PackageFileGoneError(sha256);
    }
    // Anything else is storage failing now.
    const failed = put.status === "rejected" ? put : piped;
    const error: unknown =
      failed.status === "rejected" ? failed.reason : undefined;
    log.error("packages.file_copy_failed", {
      sha256,
      ...errorFields(error),
    });
    throw dependencyErrors.create("dependency.unchecked");
  }
};
