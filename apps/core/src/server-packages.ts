import { versionErrors } from "@grasp-os/shared/app-releases";
import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { log } from "@grasp-os/shared/log";
import { packageFileOf } from "@grasp-os/shared/packages";
import { pageErrors } from "@grasp-os/shared/pages";

import {
  PackageFileGoneError,
  packageFileKey,
  recordedAs,
} from "./packages/files.ts";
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
 * `PackageFileGoneError`, naming the manifest the build read them by
 * (`manifest`), which whoever built with it forgets (app-inspection.ts
 * `withPackagesKept`).
 */
export const packageFilesReader =
  (
    env: { FILES: Pick<R2Bucket, "get"> },
    manifest: string | null
  ): PackageReader =>
  async (sha256, bytes) => {
    const object = await env.FILES.get(packageFileKey(sha256));
    if (
      object === null ||
      object.size !== bytes ||
      !recordedAs(object, sha256)
    ) {
      await object?.body.cancel();
      log.error("packages.file_missing", { sha256 });
      throw new PackageFileGoneError(sha256, [manifest]);
    }
    return await object.arrayBuffer();
  };

/**
 * The most memory this core isolate's package texts take at once, the
 * bytes of the reads under way among them: three App isolates' worth of
 * plain text at the most an App's server code loads
 * (`serverPackageBytes`), or one and a half of text held two bytes a
 * character.
 */
const packageTextsBytes = 24 * 1024 * 1024;

/** A package file's text as `packageTexts` holds it, what it takes in memory, and how many calls under way use it. */
interface HeldText {
  readonly text: string;
  readonly cost: number;
  using: number;
}

/** A package file being read: its text once in hand, and how many calls under way wait for it. */
interface TextRead {
  readonly text: Promise<HeldText>;
  readonly waiting: { count: number };
}

/**
 * The package texts this core isolate holds, by their bytes' SHA-256,
 * the one used last at the end: bounded by what they take in memory
 * (`packageTextsBytes`), the least recently used going first, never one a
 * call under way uses (`using`). `held` is what they take; `reserved`
 * what the reads under way take (`reading`, one a file, whichever calls
 * need it waiting for it): each one's bytes as read, and, while they are
 * decoded, the most their text can take. A read's reservation ends as its
 * text is held, its bytes let go of.
 */
const packageTexts = {
  texts: new Map<string, HeldText>(),
  reading: new Map<string, TextRead>(),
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
      packageTexts.held -= held.cost;
    }
  }
  return packageTexts.held + packageTexts.reserved + bytes <= packageTextsBytes;
};

/** Too much of the App's packages in use or being read to read more: the sandbox busy for now. */
const tooMuchAtOnce = (): SandboxUnavailableError =>
  new SandboxUnavailableError(
    "Too much of the App's packages is being read at once.",
    { status: 503, started: false }
  );

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * `found`, package file `name`'s bytes as read: checked against its size
 * and SHA-256, `version.artifact_corrupt` for one missing or changed,
 * which never runs.
 */
const checkedBytes = async (
  { name, sha256, bytes }: ServerPackage,
  found: ArrayBuffer | Uint8Array | undefined
): Promise<Uint8Array> => {
  if (
    found === undefined ||
    found.byteLength !== bytes ||
    (await sha256HexOfBytes(found)) !== sha256
  ) {
    log.error("release.artifact_corrupt", { path: name, sha256 });
    throw versionErrors.create("version.artifact_corrupt", { path: name });
  }
  return found instanceof Uint8Array ? found : new Uint8Array(found);
};

/**
 * Whether UTF-8 `bytes` hold a character past U+00FF: a byte that starts
 * one is 0xC4 or more, every other byte below it. A text of only
 * characters up to U+00FF is held one byte a character, any other two.
 */
const heldWide = (bytes: Uint8Array): boolean => {
  for (const byte of bytes) {
    if (byte >= 0xc4) {
      return true;
    }
  }
  return false;
};

/**
 * Package file `file` read by `read` for `waiting` (`packageTexts.reading`),
 * checked, decoded as UTF-8 and held, used by every call waiting for it.
 * Its bytes are reserved by whoever started it; the most its text can
 * take is reserved as it is decoded, room made for it, or the sandbox is
 * busy for now.
 */
const readText = async (
  read: PackageReader,
  file: ServerPackage,
  waiting: () => number
): Promise<HeldText> => {
  const bytes = await checkedBytes(file, await read(file.sha256, file.bytes));
  const wide = heldWide(bytes);
  const most = wide ? 2 * file.bytes : file.bytes;
  if (!madeRoomFor(most)) {
    throw tooMuchAtOnce();
  }
  packageTexts.reserved += most;
  try {
    let text: string;
    try {
      text = decoder.decode(bytes);
    } catch {
      throw versionErrors.create("version.artifact_corrupt", {
        path: file.name,
      });
    }
    const held: HeldText = {
      text,
      cost: wide ? 2 * text.length : text.length,
      using: waiting(),
    };
    // Held, and no longer being read, at once: every call finds it one way.
    packageTexts.texts.set(file.sha256, held);
    packageTexts.held += held.cost;
    packageTexts.reading.delete(file.sha256);
    return held;
  } finally {
    packageTexts.reserved -= most;
  }
};

/**
 * `packages` as an isolate's modules, for `run`, in hand before it runs:
 * each from this isolate's `packageTexts` where it holds it, storage not
 * read; one being read for another call, once that read is done; else
 * read by `read`, one after the other, checked, and kept there. Each is
 * used by this call until `run` ends, and never let go of meanwhile. A
 * read that fails, or finds the bytes changed, fails every call waiting
 * for it, nothing kept of it: the next call reads again. Too much in use
 * or being read by calls under way to read them is the sandbox busy for
 * now (503), which no later call inherits.
 */
export const withPackageTexts = async <T>(
  read: PackageReader,
  packages: readonly ServerPackage[],
  run: (texts: Record<string, string>) => Promise<T>
): Promise<T> => {
  const used = new Map<string, HeldText>();
  const waited: { sha256: string; text: Promise<HeldText> }[] = [];
  const missing = new Map<string, ServerPackage>();
  try {
    for (const file of packages) {
      const { sha256 } = file;
      const held = packageTexts.texts.get(sha256);
      const reading = packageTexts.reading.get(sha256);
      if (used.has(sha256) || missing.has(sha256)) {
        // The same bytes under another name: already this call's.
      } else if (held !== undefined) {
        // Used last now: to the end.
        packageTexts.texts.delete(sha256);
        packageTexts.texts.set(sha256, held);
        held.using += 1;
        used.set(sha256, held);
      } else if (reading === undefined) {
        missing.set(sha256, file);
      } else if (!waited.some((wait) => wait.sha256 === sha256)) {
        reading.waiting.count += 1;
        waited.push({ sha256, text: reading.text });
      }
    }
    const reserving = [...missing.values()].reduce(
      (sum, { bytes }) => sum + bytes,
      0
    );
    if (!madeRoomFor(reserving)) {
      throw tooMuchAtOnce();
    }
    packageTexts.reserved += reserving;
    // One after the other: what a failure stops is the rest.
    let before: Promise<unknown> = Promise.resolve();
    for (const file of missing.values()) {
      const after = before;
      const waiting = { count: 1 };
      const text = (async () => {
        try {
          await after;
          return await readText(read, file, () => waiting.count);
        } finally {
          packageTexts.reserved -= file.bytes;
          if (packageTexts.reading.get(file.sha256)?.waiting === waiting) {
            packageTexts.reading.delete(file.sha256);
          }
        }
      })();
      packageTexts.reading.set(file.sha256, { text, waiting });
      waited.push({ sha256: file.sha256, text });
      before = text;
    }
    const outcomes = await Promise.allSettled(
      waited.map(async ({ text }) => await text)
    );
    const failed = outcomes.find(
      (outcome): outcome is PromiseRejectedResult =>
        outcome.status === "rejected"
    );
    for (const [at, outcome] of outcomes.entries()) {
      const wait = waited[at];
      if (outcome.status === "fulfilled" && wait !== undefined) {
        used.set(wait.sha256, outcome.value);
      }
    }
    if (failed !== undefined) {
      throw failed.reason;
    }
    const texts: Record<string, string> = {};
    for (const { name, sha256 } of packages) {
      const held = used.get(sha256);
      if (held !== undefined) {
        texts[name] = held.text;
      }
    }
    return await run(texts);
  } finally {
    for (const held of used.values()) {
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
