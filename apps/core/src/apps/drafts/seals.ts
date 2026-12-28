import { compilerVersion } from "@grasp-os/compiler";
import { definitionText } from "@grasp-os/runtime/definition";
import type { AppDefinition } from "@grasp-os/runtime/definition";
import { versionErrors } from "@grasp-os/shared/app-releases";
import { dependencyErrors } from "@grasp-os/shared/dependencies";
import { sha256Hex } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { draftSealFailures } from "@grasp-os/shared/functions";
import type { AppId } from "@grasp-os/shared/ids";
import { errorFields, log } from "@grasp-os/shared/log";
import { z } from "zod";

import sealCode from "#seal-code";

import { appPackageModules } from "../../packages/build.ts";
import { PackageFileGoneError } from "../../packages/files.ts";
import { appPreview } from "../../platform/durable-objects.ts";
import { appKind, draftDefinition, draftOwnDefinition } from "../apps.ts";
import {
  buildCachePrefix,
  inOrder,
  isHeld,
  readCache,
  writeCache,
} from "../versions/build-cache.ts";
import { appCodeAndTestFiles } from "../versions/builds.ts";
import { bundlesRevoked } from "../versions/release-in-force.ts";
import { loadDraftRelease } from "../versions/releases.ts";
import type { Release } from "../versions/releases.ts";
import { sealDraftRelease } from "../versions/sealing.ts";
import { packageFilesReader } from "../versions/server-packages.ts";
import type { PackageReader } from "../versions/server-packages.ts";
import { filesOf } from "./drafts.ts";
import type { DraftState } from "./store.ts";

// A draft App sealed (apps/versions/sealing.ts `sealDraftRelease`): its code
// and tests built, inspected and checked into the release the version it
// would become seals to, which its preview runs (runs.ts). A seal
// takes seconds when its builds are cached and minutes when they aren't,
// so it is made once for what decides it and kept:
//
// - in R2, signed as the build cache's entries are
//   (apps/versions/build-cache.ts), under a key of exactly what decides the
//   seal (`draftSealKey`), so a seal outlives the isolate and the object that
//   made it, and any isolate reads it back rather than seal again;
// - made by the App's preview object alone (preview.ts `seal`), once
//   per key however many ask, from whichever isolate (`DraftSeals`): its
//   work belongs to the object, so a caller that goes, cancelled or past
//   its deadline, leaves it running for the next to read.
//
// What decides a seal, its key: the entry's format (`draftSealFormat`),
// core's own part of a seal (`sealCode`: a hash of the code that decides
// it, build-seal-code.ts), the toolchain (`compilerVersion`: the
// compiler, the kit and the SDKs), the App, the
// version it would become, its code and tests, its definition, and the
// files of the App's approved packages its server code imports (`packagesOf`:
// their manifest's key, which names the graph, what it imports and the
// package builder's version, so a new builder seals anew). Not
// the deploy: core deploys many times a day, and a deploy that changes
// none of these seals the same bytes. An entry a release can't load all
// the same (`loadDraftRelease` refuses it) is a miss, and sealed again.
// Pages are left
// out: a seal reads none, so a write of a page seals nothing again. A
// package approval revoked as malware since stops a sealed draft that
// bundles it from loading (`requireApprovedPackages`), as it stops a
// version (`loadRelease`). A sealed draft names its packages' files but
// holds none: its preview reads them where the builder keeps them
// (apps/versions/server-packages.ts `packageFilesReader`), before a call. Kept
// there as a cache, they may be swept: a call that finds one gone has the
// preview build its draft again, which asks the builder again and seals again
// (`draftPackagesReader`).
//
// Threat model, on top of the preview's (runs.ts):
//
// - A forged or changed entry in the bucket, to run other code than the
//   draft's: its MAC under a key derived from core's secret binds its text
//   to its key (apps/versions/build-cache.ts), and every byte is checked
//   against the manifest's hashes as it loads (`loadDraftRelease`); one that
//   fails either is a miss, logged, and the draft is sealed again over it.
// - One App's seal served for another: the key names the App, under a
//   prefix of its own, which the MAC binds; the object that seals is the
//   App's own and works out the key itself, never taking one from a
//   caller.
// - Someone who doesn't build the App: nothing here reads who asks. Every
//   way to a sealed draft (runs.ts) checks that they build it first.
// - What a removed App leaves: its preview's discard deletes its seals
//   (`DraftSeals.forget`), and only that object writes them, never once it
//   discarded them: a read never rewrites one. The build cache's sweep
//   deletes any seal 30 days after it was made (apps/versions/builds.ts
//   `sweepBuilds`), and the next ask seals it again; but not one a build of the
//   App's preview runs on (`holdSeal`), which lives as long as that build.

/**
 * The shape of a sealed draft's entry (`entrySchema`); another is a miss.
 * Raised only with a change of that shape: what core's code puts in a
 * seal is in the key by its content (`sealCode`), so no change of that
 * code needs it raised. Its entry crosses releases as the App's preview
 * object answers `seal` while a deploy reaches every object, so raising
 * it is for a change of the entry, never of the key alone.
 */
const draftSealFormat = 2;

/**
 * What seals a draft now, beside its source: the entry's format, core's
 * seal code and the toolchain. A seal, or a preview built on one
 * (preview-results.ts), made by another is not one of now.
 */
export const sealedBy = JSON.stringify([
  draftSealFormat,
  sealCode,
  compilerVersion,
]);

/** Where an App's sealed drafts are kept, under the build cache's prefix. */
const sealsPrefix = (app: AppId): string =>
  `${buildCachePrefix}draft-seal/${app}/`;

/** A draft to seal: its code and tests alone, and its definition. */
export interface DraftSeal {
  readonly app: AppId;
  /** The version it would become. */
  readonly version: number;
  /**
   * Its code and test files (apps/versions/builds.ts `appCodeAndTestFiles`), by
   * path.
   */
  readonly files: Readonly<Record<string, string>>;
  readonly definition: AppDefinition;
}

/** A draft's files and definition, as its seal reads them. */
export interface DraftSource {
  readonly files: Map<string, string>;
  readonly definition: AppDefinition;
}

/**
 * `draft`'s files and definition (apps/apps.ts); null for a draft of an App
 * with no version that holds nothing, which has nothing to seal. Its
 * files as `files` gives them, where its caller read them already.
 */
export const draftSource = async (
  env: Env,
  app: AppId,
  draft: DraftState,
  files?: ReadonlyMap<string, string>
): Promise<DraftSource | null> => {
  const held = await draftDefinition(env, app, draft);
  return held === null
    ? null
    : {
        files:
          files === undefined
            ? await filesOf(env, appKind, app, draft)
            : new Map(files),
        definition: draftOwnDefinition(draft, held.definition),
      };
};

/**
 * What of `source`, a draft of `app` as `version`, its seal reads: its
 * code and tests (`appCodeAndTestFiles`, the very selection its build and
 * check make), and its definition.
 */
export const sealOfSource = (
  app: AppId,
  version: number,
  { files, definition }: DraftSource
): DraftSeal => ({
  app,
  version,
  files: appCodeAndTestFiles(Object.fromEntries(files)),
  definition,
});

/**
 * The approved packages `seal`'s server code is built with: the graph of
 * its App's current approval, and the key of the manifest of the files it
 * imports of them (packages/build.ts `appPackageModules`); both null for an
 * App with no approval.
 */
interface SealPackages {
  readonly graph: string | null;
  readonly manifestKey: string | null;
}

/** `seal`'s approved packages (`SealPackages`). */
const packagesOf = async (env: Env, seal: DraftSeal): Promise<SealPackages> => {
  const built = await appPackageModules(env, seal.app, "worker", seal.files);
  return {
    graph: built?.graphHash ?? null,
    manifestKey: built?.manifestKey ?? null,
  };
};

/** `draftSealKey`, with the App's approved packages as given. */
const keyOf = async (
  seal: DraftSeal,
  packages: SealPackages
): Promise<string> => {
  const parts = [
    sealedBy,
    seal.app,
    seal.version,
    inOrder(seal.files),
    definitionText(seal.definition),
    packages.graph,
    packages.manifestKey,
  ];
  return `${sealsPrefix(seal.app)}${await sha256Hex(JSON.stringify(parts))}.json`;
};

/**
 * Where `seal` is kept: the hash of everything that decides it (see the
 * header), so any change to one of them is another key.
 */
export const draftSealKey = async (
  env: Env,
  seal: DraftSeal
): Promise<string> => await keyOf(seal, await packagesOf(env, seal));

/** A sealed draft as its entry holds it: the manifest, and each artifact's text by hash. */
const entrySchema = z.strictObject({
  format: z.literal(draftSealFormat),
  manifest: z.string(),
  manifestHash: z.string(),
  artifacts: z.record(z.string(), z.string()),
  /** The key of the manifest of its server code's packages, as its build read it: what a file of them found gone forgets. */
  packagesManifest: z.string().nullable(),
});

/** What a sealed entry's manifest is read for: its artifacts' paths. */
const manifestPathsSchema = z.object({
  artifacts: z.array(z.object({ path: z.string() })),
});

/**
 * Where a release names its server code's package files:
 * `packages/<graph>/<address>.js` (apps/versions/sealing.ts).
 */
const packagePathGraph = /^packages\/(?<graph>[0-9a-f]{64})\//u;

/**
 * Whether the entry `text` names no approved packages' files but those of
 * graph `packages`: its builds read the App's approval themselves, which
 * may change while they run.
 */
const bundlesOnly = (text: string, packages: string | null): boolean => {
  const { manifest } = entrySchema.parse(JSON.parse(text));
  const { artifacts } = manifestPathsSchema.parse(JSON.parse(manifest));
  return artifacts.every(
    ({ path }) =>
      (packagePathGraph.exec(path)?.groups?.graph ?? packages) === packages
  );
};

const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const encoder = new TextEncoder();

/**
 * `seal` sealed (`sealDraftRelease`), as the text its entry keeps: throws
 * as the seal does, a draft's own failure (`draftSealFailures`) included.
 */
const sealEntry = async (
  env: Env,
  { app, version, files, definition }: DraftSeal
): Promise<string> => {
  const sealed = await sealDraftRelease(
    env,
    { app, version },
    new Map(Object.entries(files)),
    definition
  );
  return JSON.stringify({
    format: draftSealFormat,
    manifest: sealed.manifest,
    manifestHash: sealed.manifestHash,
    packagesManifest: sealed.packagesManifest,
    // A release's artifacts are text (apps/versions/sealing.ts `artifactOf`).
    artifacts: Object.fromEntries(
      sealed.artifacts.map(({ sha256, bytes }) => [
        sha256,
        decoder.decode(bytes),
      ])
    ),
  });
};

/**
 * Reads App `app`'s sealed draft's package files where core keeps the
 * builder's (`packageFilesReader`). One gone (swept, as that is a cache)
 * has its preview build the draft again (preview.ts
 * `packageFilesGone`), which asks the builder again and seals again; the
 * read fails all the same, its call told the App is still being prepared.
 * A failure to have it built again is logged, never thrown.
 */
const draftPackagesReader = (
  env: Pick<Env, "FILES" | "APP_PREVIEWS" | "DURABLE_OBJECT_JURISDICTION">,
  app: AppId,
  /** The key of the manifest that names them, as the seal's build read it. */
  manifest: string | null
): PackageReader => {
  const read = packageFilesReader(env, manifest);
  return async (sha256, bytes) => {
    try {
      return await read(sha256, bytes);
    } catch (error) {
      if (error instanceof PackageFileGoneError) {
        try {
          await appPreview(env, app).packageFilesGone(error.manifests);
        } catch (error_) {
          log.warn("preview.not_built_again", {
            appId: app,
            ...errorFields(error_),
          });
        }
      }
      throw error;
    }
  };
};

/**
 * The release `text`, an entry of `seal`'s, holds, every byte checked
 * against its manifest (`loadDraftRelease`); undefined, logged, for one
 * of another format or that doesn't check.
 */
export const releaseOfEntry = async (
  env: Pick<Env, "FILES" | "APP_PREVIEWS" | "DURABLE_OBJECT_JURISDICTION">,
  seal: Pick<DraftSeal, "app" | "version">,
  text: string
): Promise<Release | undefined> => {
  let entry: z.infer<typeof entrySchema>;
  try {
    entry = entrySchema.parse(JSON.parse(text));
  } catch {
    log.warn("draft.seal_unread", { app: seal.app });
    return undefined;
  }
  const { artifacts, packagesManifest } = entry;
  try {
    return await loadDraftRelease(
      { app: seal.app, version: seal.version },
      entry,
      async (sha256) =>
        await Promise.resolve(
          Object.hasOwn(artifacts, sha256)
            ? encoder.encode(artifacts[sha256])
            : undefined
        ),
      draftPackagesReader(env, seal.app, packagesManifest)
    );
  } catch (error) {
    if (versionErrors.codeOf(error) === undefined) {
      throw error;
    }
    log.error("draft.seal_corrupt", { app: seal.app, ...errorFields(error) });
    return undefined;
  }
};

/**
 * The sealed draft kept under `key`, if one is that loads. With
 * `throwOnError`, transient R2 I/O errors propagate rather than reading
 * as a miss so callers don't wipe a valid kept build during an R2 hiccup.
 */
export const readSeal = async (
  env: Env,
  key: string,
  seal: Pick<DraftSeal, "app" | "version">,
  { throwOnError = false }: { throwOnError?: boolean } = {}
): Promise<{ text: string; release: Release } | undefined> => {
  // Never rewritten by a read: only the App's preview object writes it.
  const text = await readCache(env, key, { refresh: false, throwOnError });
  if (text === undefined) {
    return undefined;
  }
  const release = await releaseOfEntry(env, seal, text);
  return release === undefined ? undefined : { text, release };
};

/**
 * Marks the sealed draft kept under `key` held (apps/versions/build-cache.ts
 * `heldMark`): a build of its App's preview runs on it (preview.ts),
 * so no sweep takes it, and the App's object deletes it once no build it
 * keeps names it. False once it is gone (one the sweep took before).
 */
export const holdSeal = async (env: Env, key: string): Promise<boolean> => {
  const kept = await env.FILES.head(key);
  if (kept === null) {
    return false;
  }
  if (!isHeld(kept)) {
    const text = await readCache(env, key, {
      refresh: false,
      throwOnError: true,
    });
    if (text === undefined) {
      return false;
    }
    await writeCache(env, key, text, { held: true });
  }
  return true;
};

/**
 * Refuses `release` while any approved package graph it bundles is no
 * longer in force (revoked as malware since, rescan.ts): as a version's
 * load does (`loadRelease`), checked at every use.
 */
export const requireApprovedPackages = async (
  env: Env,
  release: Release
): Promise<void> => {
  if (
    release.packageGraph !== null &&
    (await bundlesRevoked(env, [release.packageGraph]))
  ) {
    throw dependencyErrors.create("dependency.revoked");
  }
};

/** How long a draft's own seal failure answers for it before it is sealed again. */
const failureKeptMs = 60_000;

/**
 * The seals of one App's drafts, made in its preview object
 * (preview.ts): one per key, shared by every ask while it runs, from
 * any isolate, and kept in R2 once made. Nothing runs under the object's
 * `blockConcurrencyWhile` and nothing is written to its storage: a seal
 * awaits builds and the sandbox, never the object's storage, so the
 * object takes its other calls meanwhile. A seal goes on when the call
 * that started it goes; one the object's restart cut short is started
 * again by the next ask, as nothing of it was kept but the entry, which
 * it writes last.
 *
 * A draft that doesn't seal for its own fault (`draftSealFailures`: its
 * code doesn't build, throws as it registers, or declares what it
 * doesn't register) is answered so for a minute, however many calls and
 * live queries ask, rather than inspected again for each; anything else
 * (the sandbox away, the object reset) is never kept.
 */
export class DraftSeals {
  /** The seals running now, by key: shared within the object alone. */
  readonly #running = new Map<string, Promise<string>>();
  /** The draft's own failures, by key, and until when each answers. */
  readonly #failed = new Map<string, { error: Error; until: number }>();
  /** Whether the App was removed: nothing is kept for it any more. */
  #discarded = false;

  /** The entry of `seal`, kept or made now (see above). */
  async seal(env: Env, seal: DraftSeal): Promise<string> {
    const packages = await packagesOf(env, seal);
    const key = await keyOf(seal, packages);
    const now = Date.now();
    for (const [failedKey, { until }] of this.#failed) {
      if (until <= now) {
        this.#failed.delete(failedKey);
      }
    }
    const failed = this.#failed.get(key);
    if (failed !== undefined) {
      throw failed.error;
    }
    const running =
      this.#running.get(key) ?? this.#start(env, key, seal, packages);
    return await running;
  }

  /**
   * Deletes every sealed draft of `app`, and keeps none from now on, a
   * seal under way included: its App was removed (apps/removal.ts).
   */
  async forget(env: Pick<Env, "FILES">, app: AppId): Promise<void> {
    this.#discarded = true;
    let cursor: string | undefined;
    do {
      // oxlint-disable-next-line no-await-in-loop -- one page after the other
      const listed: R2Objects = await env.FILES.list({
        prefix: sealsPrefix(app),
        ...(cursor === undefined ? {} : { cursor }),
      });
      if (listed.objects.length > 0) {
        // oxlint-disable-next-line no-await-in-loop -- see above
        await env.FILES.delete(listed.objects.map(({ key }) => key));
      }
      cursor = listed.truncated ? listed.cursor : undefined;
    } while (cursor !== undefined);
  }

  /** Starts the seal of `seal` under `key`, sharing it until it settles. */
  async #start(
    env: Env,
    key: string,
    seal: DraftSeal,
    /** The approved packages `key` names. */
    packages: SealPackages
  ): Promise<string> {
    const work = (async (): Promise<string> => {
      const started = Date.now();
      try {
        // Kept already: by an ask before this one, or a seal before the
        // object's restart.
        const kept = await readSeal(env, key, seal);
        if (kept !== undefined) {
          return kept.text;
        }
        let text: string;
        try {
          text = await sealEntry(env, seal);
          // Sealed while the App's approval changed: its builds bundled
          // other packages than its key names. Kept nowhere, and answered
          // as still under way: the next ask seals under the key of the
          // approval as it is then (a change of approval prepares it too).
          if (!bundlesOnly(text, packages.graph)) {
            throw versionErrors.create("version.seal_slow");
          }
        } catch (error) {
          const own =
            isExpectedError(error) && draftSealFailures.has(error.code);
          if (own) {
            this.#failed.set(key, {
              error,
              until: Date.now() + failureKeptMs,
            });
          }
          log.info("draft.seal", {
            outcome: own ? error.code : "failed",
            ms: Date.now() - started,
          });
          throw error;
        }
        if (!this.#discarded) {
          await writeCache(env, key, text);
        }
        // How long a seal takes, made: what a caller's deadline is set against.
        log.info("draft.seal", {
          outcome: "sealed",
          ms: Date.now() - started,
          bytes: text.length,
        });
        return text;
      } finally {
        this.#running.delete(key);
      }
    })();
    this.#running.set(key, work);
    return await work;
  }
}
