// oxlint-disable max-classes-per-file -- a load, and the two ways it fails a call: busy, and unread
import { versionErrors } from "@grasp-os/shared/app-releases";
import { deadline } from "@grasp-os/shared/deadline";
import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { functionErrors } from "@grasp-os/shared/functions";
import { log } from "@grasp-os/shared/log";
import { packageFileOf } from "@grasp-os/shared/packages";
import { pageErrors } from "@grasp-os/shared/pages";

import {
  LoadSlots,
  packageLoadsAtOnce,
  packageRoomWaitMs,
} from "./load-slots.ts";
import type { Slot } from "./load-slots.ts";
import {
  PackageFileGoneError,
  hasSha256,
  packageFileKey,
} from "./packages/files.ts";
import { SandboxUnavailableError } from "./sandboxed.ts";

// The files of an App's approved packages its server code loads: never
// part of its modules, which import each by its name (`<address>.js`,
// the compiler's `packageFileOf`). An isolate takes a module's code only
// as a string, so each is read from storage, checked against its SHA-256
// and decoded only as an isolate of them starts: on Cloudflare as the
// Worker Loader asks for the isolate's modules, which it then keeps under
// the isolate's name, so a warm isolate's calls read nothing. On-prem the
// sandbox keeps them as files and core sends only those it lacks
// (sandboxed.ts `storedOnHost`).
// Nothing is kept here after: a load runs in one of the isolate's few
// slots (`packageLoadSlots`), taken once one is free, until the
// caller's deadline, and held until the isolate started: whichever call
// enters it first says so (`started`, before App code runs), as the
// Loader holds its copy of the texts until then (load-slots.ts).
// Its texts are held in one place (`PackageLoad`), emptied as they are
// handed over.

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

/**
 * An isolate's package files: which, how each is read, and their load
 * where core hands their texts over itself (`loadPackages`).
 */
export interface PackageFiles {
  readonly files: readonly ServerPackage[];
  readonly read: PackageReader;
  readonly load: () => Promise<PackageLoad>;
}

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
      !hasSha256(object, sha256)
    ) {
      await object?.body.cancel();
      log.error("packages.file_missing", { sha256 });
      throw new PackageFileGoneError(sha256, [manifest]);
    }
    return await object.arrayBuffer();
  };

/**
 * The slots this core isolate loads package files in, for every call and
 * App together (load-slots.ts).
 */
export const packageLoadSlots = new LoadSlots(packageLoadsAtOnce);

/**
 * No slot to load package files in before the deadline of the wait for
 * one, or the load's own slot ran out before it was handed over: the
 * App's code never started; its caller, and whoever reads why, is told
 * the App is busy (function-host.ts).
 */
export class PackageTextsBusyError extends SandboxUnavailableError {
  override name = "PackageTextsBusyError";

  constructor(options?: ErrorOptions) {
    super(functionErrors.create("function.sandbox_busy").message, {
      ...options,
      status: 503,
      started: false,
    });
  }
}

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/** How many package files one load reads at once. */
export const readsAtOnce = 6;

/**
 * Reads each of `items` with `read`, `readsAtOnce` at a time, each reader
 * taking the next item none took yet, as a load reads its files: the
 * first read that fails fails the whole, and stops the rest, no item read
 * after it.
 */
export const readEachAtOnce = async <Item>(
  items: readonly Item[],
  read: (item: Item) => Promise<void>
): Promise<void> => {
  let next = 0;
  let failed = false;
  const reader = async (): Promise<void> => {
    for (
      let item = items[next];
      item !== undefined && !failed;
      item = items[next]
    ) {
      next += 1;
      try {
        // oxlint-disable-next-line no-await-in-loop -- one item after another for each reader
        await read(item);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  };
  await Promise.all(
    Array.from({ length: Math.min(readsAtOnce, items.length) }, reader)
  );
};

/**
 * Package file `file`'s text, read by `read`: checked against its size and
 * SHA-256 and decoded as UTF-8, `version.artifact_corrupt` for one missing,
 * changed or not text, which never runs. Never read nor decoded once
 * `slot` is over: the load is busy then.
 */
const textOf = async (
  read: PackageReader,
  file: ServerPackage,
  slot: Slot
): Promise<string> => {
  if (slot.over()) {
    throw new PackageTextsBusyError();
  }
  const found = await read(file.sha256, file.bytes);
  if (
    found === undefined ||
    found.byteLength !== file.bytes ||
    (await sha256HexOfBytes(found)) !== file.sha256
  ) {
    log.error("release.artifact_corrupt", {
      path: file.name,
      sha256: file.sha256,
    });
    throw versionErrors.create("version.artifact_corrupt", { path: file.name });
  }
  if (slot.over()) {
    throw new PackageTextsBusyError();
  }
  try {
    return decoder.decode(found);
  } catch {
    throw versionErrors.create("version.artifact_corrupt", { path: file.name });
  }
};

/**
 * Package files loaded for one isolate's start, in a slot of their own
 * (`packageLoadSlots`), until handed over where they run: the one place
 * their texts are held. `modulesWith` makes the isolate's modules with
 * them, a record only it keeps; `handOver` deletes every text from that
 * record and from itself, so nothing here holds them once they have gone.
 * Its slot is given back (`giveBack`) only once what took them has read
 * them: the Loader, by the time the isolate started and its first call
 * entered, whichever call that is. A load
 * never given back (its holder's request ended) holds its slot no longer
 * than the slot lasts.
 */
export class PackageLoad {
  #texts: Map<string, string> | undefined;
  #made: Record<string, string> | undefined;
  readonly #slot: Slot | undefined;

  constructor(texts: Map<string, string>, slot: Slot | undefined) {
    this.#texts = texts;
    this.#slot = slot;
  }

  /**
   * `base` with the package texts among them, for the isolate to take
   * now: the load busy (`PackageTextsBusyError`) and let go of if its
   * slot ran out meanwhile, or once it was handed over.
   */
  modulesWith(base: Readonly<Record<string, string>>): Record<string, string> {
    const texts = this.#texts;
    if (texts === undefined || this.#slot?.over() === true) {
      this.handOver();
      throw new PackageTextsBusyError();
    }
    this.#made = { ...Object.fromEntries(texts), ...base };
    return this.#made;
  }

  /** That the modules have gone where they run: nothing here holds a text after. */
  handOver(): void {
    const texts = this.#texts;
    const made = this.#made;
    this.#texts = undefined;
    this.#made = undefined;
    if (texts !== undefined && made !== undefined) {
      for (const [name, text] of texts) {
        if (made[name] === text) {
          Reflect.deleteProperty(made, name);
        }
      }
    }
  }

  /** Whether its slot is held still: neither given back nor past its time. */
  held(): boolean {
    return this.#slot !== undefined && !this.#slot.over();
  }

  /** That what took the texts has read them: its slot is free. */
  giveBack(): void {
    this.handOver();
    this.#slot?.giveBack();
  }
}

/**
 * `packages`, each read by `read`, checked and decoded, `readsAtOnce` at
 * a time, in a slot App `app` takes before any is read, looked for until
 * `until` aborts (`PackageTextsBusyError`). A slot that runs out before
 * the last file is decoded fails the load as busy, nothing kept. A read
 * that fails, or finds the bytes changed, fails this load alone, no
 * other file read after, its slot given back. None takes no slot.
 */
export const loadPackages = async (
  read: PackageReader,
  packages: readonly ServerPackage[],
  app: string,
  until: AbortSignal
): Promise<PackageLoad> => {
  if (packages.length === 0) {
    return new PackageLoad(new Map(), undefined);
  }
  let taken: Slot;
  try {
    taken = await packageLoadSlots.take(app, until);
  } catch (error) {
    if (until.aborted) {
      throw new PackageTextsBusyError({ cause: error });
    }
    throw error;
  }
  try {
    const files = [
      ...new Map(packages.map((file) => [file.sha256, file])).values(),
    ];
    const bySha = new Map<string, string>();
    await readEachAtOnce(files, async (file) => {
      bySha.set(file.sha256, await textOf(read, file, taken));
    });
    return new PackageLoad(
      new Map(
        packages.map(({ name, sha256 }) => [name, bySha.get(sha256) ?? ""])
      ),
      taken
    );
  } catch (error) {
    taken.giveBack();
    throw error;
  }
};

/**
 * `files`, read by `read`, as App `app`'s isolate takes them: loaded in
 * a slot of the App's looked for until `packageRoomWaitMs`.
 */
export const packageFilesOf = (
  read: PackageReader,
  files: readonly ServerPackage[],
  app: string
): PackageFiles => ({
  files,
  read,
  load: async () => {
    const room = deadline(packageRoomWaitMs);
    try {
      return await loadPackages(read, files, app, room.signal);
    } finally {
      room.clear();
    }
  },
});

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
 * fails with: the sandbox busy or the reads' room taken as it is; a file changed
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
