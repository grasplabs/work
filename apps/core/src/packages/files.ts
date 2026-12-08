import { dependencyErrors } from "@grasp-os/shared/dependencies";
import { toHex } from "@grasp-os/shared/encoding";
import { errorFields, log } from "@grasp-os/shared/log";

// Where core keeps what the package builder made of an App's approved
// packages: each file of a build by the SHA-256 of its bytes, and each
// lock's types blob the same way, under `package-files/`. Core streams
// them there as the builder's answer comes (builder.ts), a piece at a
// time, never holding a whole file, and storage checks every byte
// against the SHA-256 the answer's manifest gave before it keeps it.
// A frame stages them into the App's scope (page-frame.ts) and a release
// seals them into its artifacts (app-releases.ts), each by stream,
// storage to storage, so a release or a preview never rests on what is
// kept here, and the clock sweeps what no build put for
// `packageFilesKeepMs` (pages.ts `sweepBuilds`).

const day = 24 * 60 * 60 * 1000;

/** Where the package builder's files are kept. */
export const packageFilesPrefix = "package-files/";

/** Where a file of a package build is kept: by the SHA-256 of its bytes. */
export const packageFileKey = (sha256: string): string =>
  `${packageFilesPrefix}${sha256}.js`;

/** Where a lock's types blob is kept: by the SHA-256 of its bytes. */
export const packageTypesBlobKey = (sha256: string): string =>
  `${packageFilesPrefix}${sha256}.types`;

/**
 * How long a package file is kept after it was last put: every answer of
 * the builder puts each of its files again, so a file of a build in use
 * is never older than its manifest.
 */
export const packageFilesKeepMs = 30 * day;

/**
 * How old a manifest (or a types head) may be when it is used: a day
 * short of `packageFilesKeepMs`, so every file it names was put no
 * earlier than it, and is at least a day from the sweep. One older is a
 * miss, and the builder is asked again, which puts its files again.
 */
export const packageManifestMaxAgeMs = packageFilesKeepMs - day;

/**
 * A package file missing where core keeps it, or not the bytes its
 * manifest names: whoever stages or seals it forgets the manifest that
 * names it (build.ts `forgetPackageModules`), so the next build asks the
 * builder again, which puts the file again.
 */
export class PackageFileGoneError extends Error {
  readonly sha256: string;
  constructor(sha256: string) {
    super(`Package file ${sha256} is gone, or not its bytes.`);
    this.name = "PackageFileGoneError";
    this.sha256 = sha256;
  }
}

/** Whether `kept`'s SHA-256, as storage recorded it at its put, is `sha256`. */
const recordedAs = (kept: R2Object, sha256: string): boolean =>
  kept.checksums.sha256 !== undefined &&
  toHex(new Uint8Array(kept.checksums.sha256)) === sha256;

/**
 * Streams package file `sha256` of `size` bytes from where core keeps it
 * (`packageFileKey`, or `source`) to `key`, with `options`: storage to storage, a
 * piece at a time, and checked by storage against `sha256` as it is put.
 * `PackageFileGoneError` where the file is missing, of another size, or not
 * those bytes (deleted then, logged).
 */
export const copyPackageFile = async (
  env: { FILES: Pick<R2Bucket, "get" | "put" | "delete"> },
  { sha256, size }: { readonly sha256: string; readonly size: number },
  key: string,
  options: Omit<R2PutOptions, "sha256" | "md5"> = {},
  /**
   * Where to copy it from instead: a release's artifact of it, which is
   * never deleted here (sealed-artifacts.ts collects artifacts).
   */
  source?: string
): Promise<void> => {
  const from = source ?? packageFileKey(sha256);
  const kept = await env.FILES.get(from);
  if (kept === null) {
    log.error("packages.file_missing", { sha256 });
    throw new PackageFileGoneError(sha256);
  }
  if (kept.size !== size || !recordedAs(kept, sha256)) {
    await kept.body.cancel();
    log.error("packages.file_corrupt", { sha256, bytes: kept.size });
    if (source === undefined) {
      await env.FILES.delete(from);
    }
    throw new PackageFileGoneError(sha256);
  }
  const body = new FixedLengthStream(size);
  const [piped, put] = await Promise.allSettled([
    kept.body.pipeTo(body.writable),
    env.FILES.put(key, body.readable, { ...options, sha256 }),
  ]);
  if (put.status === "rejected" || piped.status === "rejected") {
    // Storage refuses bytes other than `sha256`'s: the file isn't what
    // its manifest names. Anything else is storage failing now.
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
