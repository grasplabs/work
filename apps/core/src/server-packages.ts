import { versionErrors } from "@grasp-os/shared/app-releases";
import { sha256HexOfBytes, toHex } from "@grasp-os/shared/encoding";
import { log } from "@grasp-os/shared/log";
import { packageFileOf, serverPackageBytes } from "@grasp-os/shared/packages";
import { pageErrors } from "@grasp-os/shared/pages";

import { PackageFileGoneError, packageFileKey } from "./packages/files.ts";
import { SandboxUnavailableError } from "./sandboxed.ts";

// The files of an App's approved packages its server code loads: never
// part of its modules, which import each by its name (`<address>.js`,
// the compiler's `packageFileOf`). A Worker Loader takes a module's code
// only as a string, and keeps a failure of `getModules` under the
// isolate's name for every later call: so they are in hand before the
// Loader is asked, on every call, as the App's modules are
// (release-runner.ts), and `getModules` only hands them over. To keep
// that cheap, this core isolate holds the texts it read, by their bytes'
// SHA-256, bounded by bytes, the least recently used going first, never
// one a call under way uses (`withPackageTexts`). One not held is read
// from storage and checked against its SHA-256 before the call; a read
// that fails fails that call alone.

/** A package file an App's server code loads: its name in the isolate, and its bytes' SHA-256 and size. */
export interface ServerPackage {
  readonly name: string;
  readonly sha256: string;
  readonly bytes: number;
}

/**
 * Reads a file's bytes by their SHA-256, given how many bytes it has:
 * undefined for none (app-releases.ts `ArtifactReader`).
 */
export type PackageReader = (
  sha256: string,
  bytes: number
) => Promise<ArrayBuffer | Uint8Array | undefined>;

/** The package files a server build loads (the compiler's `AppCodeBuild.packages`), by name. */
export const serverPackagesOf = (
  packages: Readonly<Record<string, { sha256: string; size: number }>>
): ServerPackage[] =>
  Object.entries(packages)
    .map(([address, { sha256, size }]) => ({
      name: packageFileOf(address),
      sha256,
      bytes: size,
    }))
    .toSorted((a, b) => (a.name < b.name ? -1 : 1));

/**
 * Reads package files where core keeps the builder's (packages/files.ts),
 * for a build not sealed yet: its inspection and its migrations' runs as
 * it is sealed, and a draft's seal, which names them there. One missing,
 * of another size, or recorded by storage as other bytes is
 * `PackageFileGoneError`: whoever built with it forgets its manifest
 * (app-inspection.ts `withPackagesKept`).
 */
export const packageFilesReader =
  (env: { FILES: Pick<R2Bucket, "get"> }): PackageReader =>
  async (sha256, bytes) => {
    const object = await env.FILES.get(packageFileKey(sha256));
    const recorded =
      object?.checksums.sha256 === undefined
        ? undefined
        : toHex(new Uint8Array(object.checksums.sha256));
    if (object === null || object.size !== bytes || recorded !== sha256) {
      await object?.body.cancel();
      log.error("packages.file_missing", { sha256 });
      throw new PackageFileGoneError(sha256);
    }
    return await object.arrayBuffer();
  };

/**
 * The most package text this core isolate holds at once: two App
 * isolates' worth at the most an App's server code loads
 * (`serverPackageBytes`).
 */
const packageTextsBytes = 2 * serverPackageBytes;

/** A package file's text as `packageTexts` holds it, and how many calls under way use it. */
interface HeldText {
  readonly text: string;
  readonly bytes: number;
  using: number;
}

/**
 * The package texts this core isolate holds, by their bytes' SHA-256,
 * the one used last at the end: bounded by bytes (`packageTextsBytes`),
 * the least recently used going first, never one a call under way uses
 * (`using`). `reserved` counts the bytes of reads under way, which are
 * kept as they land.
 */
const packageTexts = {
  texts: new Map<string, HeldText>(),
  held: 0,
  reserved: 0,
};

/** `packageTexts`' least recently used texts no call uses let go of until `bytes` more fit: whether they do. */
const madeRoomFor = (bytes: number): boolean => {
  for (const [sha256, held] of packageTexts.texts) {
    if (
      packageTexts.held + packageTexts.reserved + bytes <=
      packageTextsBytes
    ) {
      return true;
    }
    if (held.using === 0) {
      packageTexts.texts.delete(sha256);
      packageTexts.held -= held.bytes;
    }
  }
  return packageTexts.held + packageTexts.reserved + bytes <= packageTextsBytes;
};

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * `found`, package file `name`'s bytes as read, as text: checked against
 * its size and SHA-256 and decoded as UTF-8, `version.artifact_corrupt`
 * for one missing or changed, which never runs.
 */
const checkedText = async (
  { name, sha256, bytes }: ServerPackage,
  found: ArrayBuffer | Uint8Array | undefined
): Promise<string> => {
  if (
    found === undefined ||
    found.byteLength !== bytes ||
    (await sha256HexOfBytes(found)) !== sha256
  ) {
    log.error("release.artifact_corrupt", { path: name, sha256 });
    throw versionErrors.create("version.artifact_corrupt", { path: name });
  }
  try {
    return decoder.decode(found);
  } catch {
    throw versionErrors.create("version.artifact_corrupt", { path: name });
  }
};

/**
 * `packages` as an isolate's modules, for `run`, in hand before it runs:
 * each from this isolate's `packageTexts` where it holds it, storage not
 * read; else read by `read`, one after the other, checked
 * (`checkedText`), and kept there. Each is used by this call until `run`
 * ends, and never let go of meanwhile. A read that fails, or finds the
 * bytes changed, fails this call alone, nothing kept of it: the next call
 * reads again. Too much in use by calls under way to fit them is the
 * sandbox busy for now (503), which no later call inherits.
 */
export const withPackageTexts = async <T>(
  read: PackageReader,
  packages: readonly ServerPackage[],
  run: (texts: Record<string, string>) => Promise<T>
): Promise<T> => {
  const used: HeldText[] = [];
  const missing: ServerPackage[] = [];
  for (const file of packages) {
    const held = packageTexts.texts.get(file.sha256);
    if (held === undefined) {
      missing.push(file);
    } else {
      // Used last now: to the end.
      packageTexts.texts.delete(file.sha256);
      packageTexts.texts.set(file.sha256, held);
      held.using += 1;
      used.push(held);
    }
  }
  const reserving = missing.reduce((sum, { bytes }) => sum + bytes, 0);
  try {
    if (!madeRoomFor(reserving)) {
      throw new SandboxUnavailableError(
        "Too much of the App's packages is being read at once.",
        { status: 503, started: false }
      );
    }
    packageTexts.reserved += reserving;
    try {
      for (const file of missing) {
        // One after the other: what a failure stops is the rest.
        // oxlint-disable-next-line no-await-in-loop -- see above
        const found = await read(file.sha256, file.bytes);
        // oxlint-disable-next-line no-await-in-loop -- see above
        const text = await checkedText(file, found);
        const held = packageTexts.texts.get(file.sha256) ?? {
          text,
          bytes: file.bytes,
          using: 0,
        };
        if (!packageTexts.texts.has(file.sha256)) {
          packageTexts.texts.set(file.sha256, held);
          packageTexts.held += file.bytes;
        }
        held.using += 1;
        used.push(held);
      }
    } finally {
      packageTexts.reserved -= reserving;
    }
    const texts: Record<string, string> = {};
    for (const { name, sha256 } of packages) {
      const held = packageTexts.texts.get(sha256);
      if (held !== undefined) {
        texts[name] = held.text;
      }
    }
    return await run(texts);
  } finally {
    for (const held of used) {
      held.using -= 1;
    }
  }
};

/**
 * What reading a release's package files threw before a call
 * (`failure`): core's own failure, never the App code's, which a call's
 * caller is told as it is (function-host.ts).
 */
export class PackageFilesUnreadError extends Error {
  readonly failure: Error;

  constructor(failure: Error) {
    super(failure.message, { cause: failure });
    this.name = "PackageFilesUnreadError";
    this.failure = failure;
  }
}

/**
 * `error`, which reading a release's package files threw, as a call of it
 * fails with: the sandbox busy as it is; a file changed
 * (`version.artifact_corrupt`) or one gone from where the builder keeps
 * a draft's (`PackageFileGoneError`: its draft being built again, still
 * being prepared) as core's (`PackageFilesUnreadError`); anything else, storage
 * failing, as the App not able to run right now, its code never started:
 * the next call reads again.
 */
export const packageFilesFailure = (error: unknown): unknown => {
  if (error instanceof PackageFileGoneError) {
    // Its draft built again meanwhile (release-runner.ts): sent again, it
    // runs once that is done.
    return new PackageFilesUnreadError(pageErrors.create("page.build_slow"));
  }
  if (error instanceof SandboxUnavailableError) {
    return error;
  }
  return versionErrors.codeOf(error) === "version.artifact_corrupt" &&
    error instanceof Error
    ? new PackageFilesUnreadError(error)
    : new SandboxUnavailableError(
        "The App's package files couldn't be read right now.",
        { cause: error, status: 503, started: false }
      );
};
