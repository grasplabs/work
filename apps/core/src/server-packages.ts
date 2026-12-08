// oxlint-disable max-classes-per-file -- the two ways a read of package files fails a call: busy, and unread
import { versionErrors } from "@grasp-os/shared/app-releases";
import { sha256HexOfBytes } from "@grasp-os/shared/encoding";
import { log } from "@grasp-os/shared/log";
import {
  packageFileOf,
  serverPackageTextCost,
  serverPackageTextsBytes,
} from "@grasp-os/shared/packages";
import { pageErrors } from "@grasp-os/shared/pages";

import { ByteBudget } from "./byte-budget.ts";
import type { GiveBack } from "./byte-budget.ts";
import {
  PackageFileGoneError,
  packageFileKey,
  recordedAs,
} from "./packages/files.ts";
import { SandboxUnavailableError } from "./sandboxed.ts";

// The files of an App's approved packages its server code loads: never
// part of its modules, which import each by its name (`<address>.js`,
// the compiler's `packageFileOf`). An isolate takes a module's code only
// as a string, so each is read from storage, checked against its SHA-256
// and decoded only as an isolate of them starts: on Cloudflare as the
// Worker Loader asks for the isolate's modules, which it then keeps under
// the isolate's name, so a warm isolate's calls read nothing; on-prem for
// each call, whose modules go to the sandbox with it (release-runner.ts).
// Nothing is kept here after: what a read takes in memory is leased of
// the isolate's `packageTextBudget`, taken at once or looked for until the
// caller's deadline, for as long as the texts are being read and handed
// over (byte-budget.ts).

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
 * What this core isolate gives at once to reading server package files
 * and handing their texts over (`serverPackageTextsBytes`), as leases
 * (byte-budget.ts): a read without room looks again until its deadline.
 */
export const packageTextBudget = new ByteBudget(serverPackageTextsBytes);

/**
 * How long a read of package files looks for room where its caller has no
 * deadline nearer: an isolate's start, an inspection, a migration's
 * transform, a suite of the App's tests. Past it, the App is busy. Half
 * a lease's most (byte-budget.ts `leaseMs`): a read holds its room about
 * half a second, so a wait this long means many Apps starting at once.
 */
export const packageRoomWaitMs = 5000;

/**
 * What tells that `modules`, made with package `texts` among them, have
 * gone where they run: the texts leave `modules`, so nothing here holds
 * them, and `givenBack` gives their room back.
 */
export const textsHandedOver =
  (
    modules: Record<string, string>,
    texts: Readonly<Record<string, string>>,
    givenBack: () => void
  ): (() => void) =>
  () => {
    for (const [name, text] of Object.entries(texts)) {
      if (modules[name] === text) {
        Reflect.deleteProperty(modules, name);
      }
    }
    givenBack();
  };

/**
 * Package texts can't be read before the deadline of the wait for room:
 * others' reads took the isolate's room meanwhile, or they are more than
 * it ever has. The App's code never started; its caller is told the App
 * is busy (function-host.ts).
 */
export class PackageTextsBusyError extends SandboxUnavailableError {
  override name = "PackageTextsBusyError";

  constructor(options?: ErrorOptions) {
    super("Other calls are reading their package files.", {
      ...options,
      status: 503,
      started: false,
    });
  }
}

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

/**
 * Package file `file`'s text, read by `read`: checked against its size and
 * SHA-256 and decoded as UTF-8, `version.artifact_corrupt` for one missing,
 * changed or not text, which never runs.
 */
const textOf = async (
  read: PackageReader,
  file: ServerPackage
): Promise<string> => {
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
  try {
    return decoder.decode(found);
  } catch {
    throw versionErrors.create("version.artifact_corrupt", { path: file.name });
  }
};

/**
 * What `withTexts` makes of `packages`' texts, each read by `read`, checked
 * and decoded, one after the other: an isolate's modules by name. Their
 * bytes at `serverPackageTextCost` are leased of `packageTextBudget` before
 * any is read, room looked for until `until` aborts
 * (`PackageTextsBusyError`). The lease is given back once `withTexts`
 * calls `handedOver`, as the texts have gone where they run, or once it
 * is done, however it ends; one whose caller never gets that far ends by
 * itself (byte-budget.ts `leaseMs`). Nothing of them is kept. A read that
 * fails, or finds the bytes changed, fails this call alone.
 */
export const withPackageTexts = async <T>(
  read: PackageReader,
  packages: readonly ServerPackage[],
  withTexts: (
    texts: Record<string, string>,
    handedOver: () => void
  ) => Promise<T>,
  until: AbortSignal
): Promise<T> => {
  const files = [
    ...new Map(packages.map((file) => [file.sha256, file])).values(),
  ];
  let giveBack: GiveBack | undefined;
  try {
    giveBack = await packageTextBudget.take(
      serverPackageTextCost * files.reduce((sum, { bytes }) => sum + bytes, 0),
      until
    );
  } catch (error) {
    if (until.aborted) {
      throw new PackageTextsBusyError({ cause: error });
    }
    throw error;
  }
  if (giveBack === undefined) {
    // Past the whole budget, which no server build is
    // (`serverPackageBytes`): never read.
    throw new PackageTextsBusyError();
  }
  try {
    const bySha = new Map<string, string>();
    for (const file of files) {
      // oxlint-disable-next-line no-await-in-loop -- one file after another, what a failure stops is the rest
      bySha.set(file.sha256, await textOf(read, file));
    }
    const texts: Record<string, string> = {};
    for (const { name, sha256 } of packages) {
      texts[name] = bySha.get(sha256) ?? "";
    }
    return await withTexts(texts, giveBack);
  } finally {
    giveBack();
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
