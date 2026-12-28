import { toBase64 } from "@grasp-os/shared/encoding";
import { log } from "@grasp-os/shared/log";
import { packageAssetOf } from "@grasp-os/shared/packages";
import { sharedRun } from "@grasp-os/shared/shared-runs";
import type { SharedRun } from "@grasp-os/shared/shared-runs";
import { z } from "zod";

import type { Swept } from "../../../clock/cleanup.ts";
import { packageFilesVouchMs } from "../../../packages/files.ts";
import { allInOrder } from "../../../platform/in-order.ts";
import { heldMark, isHeld } from "../../versions/build-cache.ts";
import type { FrameCode } from "./builds.ts";
import {
  frameObjectMaxBytes,
  oversizedBuild,
  preloadAddresses,
} from "./builds.ts";
import { archiveKitFiles } from "./kit-files.ts";
import {
  stagedPurpose,
  manifestPurpose,
  modulePurpose,
  packageAssetPurpose,
  signMac,
  moduleSubject,
  packageAssetSubject,
} from "./macs.ts";
import type { NamedPackageFiles } from "./package-files.ts";
import { previewPackageFiles } from "./package-files.ts";
import {
  previewScope,
  sharesAnAddress,
  framesPrefix,
  modulesPrefix,
  frameKeySuffix,
  frameKey,
  moduleKey,
  packageAssetKey,
} from "./staged.ts";
import type { FrameManifest } from "./staged.ts";

// Keeps a preview's builds where their frames load them from (`stageFrame`),
// and sweeps what no frame can load any more (`sweepPageFrames`).
//
// The App's preview takes each write of its draft in the frame it has open
// (spec 19.2.1), as Vite's dev server takes a change: core stages the
// write's modules under the preview's scope (`previewFrame`), and the page
// hands the frame the address of its page's module, which the frame
// imports from its own module address and swaps in with React Fast
// Refresh, keeping what the page holds (@grasp-os/runtime's
// preview-runtime.ts). Only the modules a write changed have new
// addresses, so only they load. Every frame's policy allows its App
// modules' directory, which takes them: a preview's frame that takes
// updates has the preview's scope, shared by every write of its draft.
// Only a frame both staged as a preview's build (`preview`, under core's
// MAC) and opened with a code core made for taking updates
// (address-route.ts `openFrame`, the draft as it is now alone) is served with
// a directory other than its own build's; a version opened read-only is
// staged in a scope of its own (`previewFrame`). The ways it could fail, and
// what closes each:
//
// - The production frame's directory holds more than its build: its
//   scope is its artifact, the hash of exactly its code, and a preview's
//   build has an artifact of its own profile and preview, never one a
//   production frame is staged under (apps/versions/builds.ts, `previewFrame`).
//   A frame whose scope isn't its own artifact runs only if it takes updates.
// - The frame runs a module of another App, or a release revoked since:
//   the directory is its own preview's scope, on the draft's own address,
//   and core serves a module there only with its MAC over its App,
//   address and scope (`pageModuleResponse`), which only staging the
//   App's own preview puts there (apps/drafts/preview-build.ts `stagedPreview`,
//   for someone who builds the App).
// - The frame runs other bytes than core built: core checks its MAC over
//   the bytes as it serves them.
// - Draft code loads a module of its own: it already runs unreviewed
//   draft code there, with fixture data, no resources, and no network but
//   its own address (`connect-src 'self'`), at the draft's own address;
//   the directory adds only modules of the same draft. Still no `data:`, no `blob:`, no eval and
//   no inline script but the document's own.

const encoder = new TextEncoder();

/** A module's Subresource Integrity: the sha384 of the bytes served. */
const moduleIntegrity = async (bytes: Uint8Array): Promise<string> =>
  `sha384-${toBase64(
    new Uint8Array(await crypto.subtle.digest("SHA-384", bytes))
  )}`;

const day = 24 * 60 * 60 * 1000;

/**
 * How long a staged build is kept after it was last staged: the clock's
 * sweep deletes what is older (`sweepPageFrames`), but what is marked
 * held (`heldMark`).
 */
const frameKeepMs = 30 * day;

/**
 * How old a staged manifest or module may be and still be used as it is:
 * past this, staging it again puts it anew, so one in use is never as old
 * as the sweep's limit.
 */
const frameRefreshMs = frameKeepMs / 2;

/**
 * How old a staged manifest may be and still stand for its modules, so
 * staging the build again reads nothing else (`stageFrame`): each was kept
 * no more than `frameRefreshMs` before it, so none is near the sweep's
 * limit while a frame of it runs.
 */
const frameVouchMs = frameRefreshMs / 2;

/** One module to stage: whose preview, where it is kept, and its bytes. */
interface StagedModule {
  app: string;
  scope: string;
  hash: string;
  bytes: Uint8Array;
  /** The approved package graph of its build, if it has packages (`moduleSubject`). */
  graph: string | undefined;
}

/**
 * Puts `body`, a file of App `app`'s preview, at `key` with `mac`, core's
 * MAC over it, and the App it is for (which serving reads first), unless
 * it is kept there already: under that very MAC (one made with a key since
 * rotated is put anew, or it would be refused as corrupt on every serve),
 * and, `held`, marked so (`heldMark`), or else recently enough that the
 * sweep won't take it soon. Two stagings at once both write the same
 * bytes.
 */
const putStaged = async (
  env: Env,
  key: string,
  body: Uint8Array | string,
  {
    mac,
    held,
    now,
    app,
    graph,
  }: {
    mac: string;
    held: boolean;
    now: Date;
    app: string;
    graph: string | undefined;
  }
): Promise<void> => {
  const kept = await env.FILES.head(key);
  if (
    kept !== null &&
    kept.customMetadata?.mac === mac &&
    (held
      ? isHeld(kept)
      : now.getTime() - kept.uploaded.getTime() < frameRefreshMs)
  ) {
    return;
  }
  await env.FILES.put(key, body, {
    customMetadata: {
      mac,
      app,
      ...(graph === undefined ? {} : { graph }),
      ...(held ? { held: heldMark } : {}),
    },
  });
};

/**
 * Deletes the modules staged for App `app`'s preview, as its removal does
 * (apps/drafts/preview.ts `discard`): every write's, in its preview's scope.
 * The object deletes the manifests it names (`deletePreviewBuilds`); a version
 * opened read-only, staged in a scope of its own build, goes with the
 * sweep.
 */
export const deletePreviewModules = async (
  env: Env,
  app: string
): Promise<void> => {
  const scope = await previewScope(app);
  const prefix = `${modulesPrefix}${scope}/`;
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- page after page
    const listed = await env.FILES.list({ prefix, limit: 1000 });
    if (listed.objects.length > 0) {
      // oxlint-disable-next-line no-await-in-loop -- page after page
      await env.FILES.delete(listed.objects.map(({ key }) => key));
    }
    if (!listed.truncated) {
      return;
    }
  }
};

/**
 * The marks `packages`, a build's package files, stage in its scope
 * (`stagePackageAssets`), by name, `<sha256>.<type>`: what a preview's
 * object lets go of beside its App modules (`deletePreviewBuilds`).
 */
export const packageAssetNames = (
  packages: FrameCode["packages"]
): string[] => [
  ...new Set(
    Object.values(packages).flatMap(({ sha256, type }) =>
      type === undefined ? [] : [packageAssetOf(sha256, type)]
    )
  ),
];

/**
 * Where `name`, staged in `scope`, is kept: an App module by its address
 * (`moduleKey`), or a package file's mark by `<sha256>.<type>`
 * (`packageAssetKey`).
 */
const stagedKey = (scope: string, name: string): string =>
  name.includes(".")
    ? `${modulesPrefix}${scope}/${name}`
    : moduleKey(scope, name);

/**
 * Deletes the manifests of the builds of App `app`'s preview of
 * `artifacts`, and `modules`, by address, with the marks of their package
 * files, by name (`packageAssetNames`), from its preview's scope, and
 * their sealed server code, by key (`seals`): what its object let go of
 * (apps/drafts/preview.ts).
 */
export const deletePreviewBuilds = async (
  env: Env,
  app: string,
  {
    artifacts,
    modules,
    seals = [],
  }: { artifacts: string[]; modules: string[]; seals?: string[] }
): Promise<void> => {
  const scope = await previewScope(app);
  // The frames first: one left never names a module gone.
  for (const keys of [
    artifacts.map((artifact) => frameKey(artifact)),
    modules.map((name) => stagedKey(scope, name)),
    seals,
  ]) {
    for (let at = 0; at < keys.length; at += 1000) {
      // oxlint-disable-next-line no-await-in-loop -- one bulk delete after another, in order
      await env.FILES.delete(keys.slice(at, at + 1000));
    }
  }
};

/**
 * Keeps `modules` where frames load them, each with core's MAC (`putStaged`),
 * `held` or not: every write settled before it answers or throws, so none
 * lands after the staging ended (apps/drafts/preview.ts deletes what one
 * left).
 */
const stageModules = async (
  env: Env,
  modules: readonly StagedModule[],
  { now, held }: { now: Date; held: boolean }
): Promise<void> => {
  if (modules.some(({ bytes }) => bytes.byteLength > frameObjectMaxBytes)) {
    throw oversizedBuild();
  }
  await allInOrder(
    modules.map(async ({ app, scope, hash, bytes, graph }) => {
      const mac = await signMac(
        env,
        modulePurpose,
        await moduleSubject(app, scope, hash, bytes, graph)
      );
      await putStaged(env, moduleKey(scope, hash), bytes, {
        mac,
        held,
        now,
        app,
        graph,
      });
    })
  );
};

/** App `app`'s preview's modules of `code`, kept under `scope` at their addresses. */
const appModules = (
  {
    modules,
    addresses,
    packageGraph,
  }: Pick<FrameCode, "modules" | "addresses" | "packageGraph">,
  app: string,
  scope: string
): StagedModule[] =>
  Object.entries(modules).map(([name, code]) => ({
    app,
    scope,
    hash: addresses[name] ?? "",
    bytes: encoder.encode(code),
    graph: packageGraph,
  }));

/**
 * Whether a manifest's package files are core's copies of the builder's
 * (packages/files.ts), which the sweep takes `packageFilesKeepMs` after
 * they were last put, as its customMetadata marks it (`isFrameStaged`).
 */
const builderFilesMark = "builder";

/** How a preview's build is staged (`stageFrame`). */
interface StageOptions {
  /** Whose preview it is. */
  app: string;
  /** Where its App modules are kept: its artifact's own scope, or its preview's (`previewFrame`). */
  scope?: string;
  /** Where the manifest of its packages is kept, as its build read it (`frameManifestSchema`). */
  packagesManifest?: string | null;
  /** Its package files as named already for its frames (`previewPackageFiles`): named here otherwise. */
  named?: NamedPackageFiles;
}

/**
 * Stages a mark of each of `packages`, a preview's package files, that is
 * no module (`namedPackageFiles`), where its frame in `scope` asks for it
 * (`packageAssetKey`), with core's MAC over what it serves
 * (`packageAssetSubject`), as `putStaged` keeps a module: `held` in a
 * preview's scope, where it goes with the App (`deletePreviewModules`),
 * or else with the sweep. Every write settled before it answers or
 * throws.
 */
const stagePackageAssets = async (
  env: Env,
  packages: NamedPackageFiles,
  {
    app,
    scope,
    graph,
    held,
    now,
  }: {
    app: string;
    scope: string;
    graph: string | undefined;
    held: boolean;
    now: Date;
  }
): Promise<void> => {
  const assets = new Map(
    Object.values(packages).flatMap(({ sha256, type }) =>
      type === undefined
        ? []
        : [[packageAssetOf(sha256, type), { sha256, type }]]
    )
  );
  await allInOrder(
    [...assets.values()].map(async ({ sha256, type }) => {
      const mac = await signMac(
        env,
        packageAssetPurpose,
        packageAssetSubject(app, scope, { sha256, graph: graph ?? "", type })
      );
      await putStaged(env, packageAssetKey(scope, sha256, type), "", {
        mac,
        held,
        now,
        app,
        graph,
      });
    })
  );
};

/**
 * Stages all of a preview's build's App modules and its manifest
 * (`stageFrame`), the manifest last; each marked held in an App's
 * preview's scope (`heldMark`). Its package files are named, never copied
 * (`namedPackageFiles`).
 */
const stageBuild = async (
  env: Env,
  artifact: string,
  code: FrameCode,
  {
    app,
    scope = artifact,
    now,
    vouch,
    packagesManifest = null,
    named,
  }: StageOptions & { now: Date; vouch: string }
): Promise<void> => {
  if (sharesAnAddress(code.addresses, code.packages)) {
    // Never one in another's place, in its scope or its import map: a
    // build no compile makes, so core's own fault, and nothing staged.
    log.error("page_frame.address_shared", { artifact });
    throw new Error(
      "A build's package file has the address of one of its App's modules."
    );
  }
  const held = scope !== artifact;
  const modules = appModules(code, app, scope);
  const [, packages] = await allInOrder([
    stageModules(env, modules, { now, held }),
    named ?? previewPackageFiles(env, code, app, scope),
  ]);
  await stagePackageAssets(env, packages, {
    app,
    scope,
    graph: code.packageGraph,
    held,
    now,
  });
  const manifest: FrameManifest = {
    entry: code.entry,
    runtime: code.runtime,
    css: code.css,
    scope,
    kit: code.kit,
    lazyKit: code.lazyKit,
    app: code.addresses,
    integrity: Object.fromEntries(
      await Promise.all(
        modules.map(
          async ({ bytes, hash }) =>
            [hash, await moduleIntegrity(bytes)] as const
        )
      )
    ),
    packages,
    preload: preloadAddresses(code, packages),
    ...(code.packageGraph === undefined
      ? {}
      : { packageGraph: code.packageGraph }),
    ...(packagesManifest === null ? {} : { packagesManifest }),
  };
  const text = JSON.stringify(manifest);
  if (encoder.encode(text).byteLength > frameObjectMaxBytes) {
    throw oversizedBuild();
  }
  await env.FILES.put(frameKey(artifact), text, {
    customMetadata: {
      mac: await signMac(env, manifestPurpose, [artifact, text]),
      // That it was staged in full under core's key now, read by the next
      // staging alone: what is served is checked by `mac`.
      staged: vouch,
      // Whose it is, so a module missing from under it drops it only for
      // its own App (`pageModuleResponse`).
      app,
      ...(held ? { held: heldMark } : {}),
      // Of the builder's files, which the sweep takes (`isFrameStaged`).
      ...(Object.keys(packages).length > 0
        ? { packageFiles: builderFilesMark }
        : {}),
    },
  });
};

/** Whether `kept`, a build's manifest as R2 holds it, says it is staged as `isFrameStaged` says, `vouch` its mark. */
const isStaged = (
  kept: R2Object | null,
  vouch: string,
  { held, now }: { held: boolean; now: Date }
): boolean => {
  if (kept === null || kept.customMetadata?.staged !== vouch) {
    return false;
  }
  const age = now.getTime() - kept.uploaded.getTime();
  if (kept.customMetadata.packageFiles === builderFilesMark) {
    return (!held || isHeld(kept)) && age < packageFilesVouchMs;
  }
  return held ? isHeld(kept) : age < frameVouchMs;
};

/**
 * Whether the build of `artifact` is staged, in full, under core's key now:
 * `held` (one in an App's preview's scope), marked so whatever its age,
 * as the sweep never takes it (`heldMark`); otherwise recently enough
 * (`frameVouchMs`) that nothing of it is near the sweep's limit. One that
 * names core's copies of the builder's package files, held or not, only
 * within `packageFilesVouchMs`: past it, the build is made and staged
 * again. One `head` and one MAC, nothing hashed.
 * What its frame's document serves is checked as it serves it all the
 * same (`pageFrameResponse`).
 */
export const isFrameStaged = async (
  env: Env,
  artifact: string,
  { held, now = new Date() }: { held: boolean; now?: Date }
): Promise<boolean> =>
  isStaged(
    await env.FILES.head(frameKey(artifact)),
    await signMac(env, stagedPurpose, artifact),
    { held, now }
  );

/** The stagings running now in this isolate, by artifact (`stageFrame`). */
const stagingsRunning = new Map<string, SharedRun<boolean>>();

/** How long one staging may take before another starts in its place. */
const stagingMs = 60 * 1000;

/**
 * Keeps a preview's build where its frame loads it, once (whether it
 * staged it now): a build whose manifest is kept, recently
 * (`frameVouchMs`), as staged in full under core's key now, is staged
 * already, and nothing else of it is read or hashed but its kit files
 * (below). Otherwise its App modules under `scope` (its artifact, or its
 * preview's, `previewFrame`) at their addresses (`stageModules`), each
 * only when not kept so already (`putStaged`), each MAC'd as App `app`'s, and
 * the build's manifest under its artifact, with core's MAC (checked on
 * serve, macs.ts). The modules go first, so a manifest is never there
 * without them; the sweep may still take one (it can't delete only if
 * unchanged), and a module or manifest not as core staged it is deleted
 * as it is served, the manifest with a module of its own scope
 * (`dropCorruptModule`), so the next open stages the build again. One staged
 * under a key since rotated is staged again in full. Opens of one build
 * at once in this isolate share one staging (`sharedRun`); in two
 * isolates both write the same bytes. The kit's files it loads are
 * archived at every open (`archiveKitFiles`), staged already or not,
 * before its manifest is staged: one gone since is put again, or the open
 * fails. Its package files are named in its manifest, never copied
 * (`namedPackageFiles`), with where the manifest of them is kept
 * (`packagesManifest`, as its build read it), for one of them found gone
 * to forget.
 */
export const stageFrame = async (
  env: Env,
  artifact: string,
  code: FrameCode,
  options: StageOptions & { now?: Date }
): Promise<boolean> =>
  await sharedRun(stagingsRunning, artifact, stagingMs, async () => {
    const now = options.now ?? new Date();
    const scope = options.scope ?? artifact;
    const held = scope !== artifact;
    // Only the files the build loads (its lazy ones among them), which its
    // artifact names: nothing else `kitCode` might hold. A preview's map
    // names the kit's other files too, which it never loaded: those are
    // never archived (kit-files.ts's threat model).
    const loaded = new Set(Object.values(code.kit));
    const [staged] = await allInOrder([
      isFrameStaged(env, artifact, { held, now }),
      archiveKitFiles(env, {
        files: Object.keys(code.kitCode).filter((file) => loaded.has(file)),
        bytesOf: async (file) =>
          await Promise.resolve(encoder.encode(code.kitCode[file] ?? "")),
      }),
    ]);
    if (staged) {
      if (held && code.packageGraph !== undefined) {
        // A preview's scope, which its builds share, holds one mark of a
        // file two of them name, under the graph of the one staged last:
        // put again under this build's, so going back to a build staged
        // before serves its files as its own graph says, never as one
        // revoked since says.
        await stagePackageAssets(
          env,
          options.named ??
            (await previewPackageFiles(env, code, options.app, scope)),
          { app: options.app, scope, graph: code.packageGraph, held, now }
        );
      }
      return false;
    }
    const vouch = await signMac(env, stagedPurpose, artifact);
    await stageBuild(env, artifact, code, { ...options, now, vouch });
    return true;
  });

/** Where the sweep left off: which prefix, and R2's cursor in it. */
const sweepKey = "page-frames-sweep.json";

/** The most objects one run of the sweep reads. */
const sweepBatch = 500;

const sweptPrefixes = [framesPrefix, modulesPrefix] as const;

const sweepStateSchema = z.object({
  prefix: z
    .int()
    .min(0)
    .max(sweptPrefixes.length - 1),
  cursor: z.string().optional(),
});

/** Whether `key` is a manifest of an older format, held or not: nothing reads it again. */
const isSuperseded = (key: string): boolean =>
  key.startsWith(framesPrefix) && !key.endsWith(frameKeySuffix);

/**
 * Deletes those of `objects` (a listing, with each one's custom metadata)
 * last staged more than `frameKeepMs` before `now`, each read again just
 * before: one staged again since the listing is kept, and none marked
 * held (`heldMark`), as listed or as read again. R2
 * deletes take no condition, so one
 * staged again between that read and the delete is still lost; the frame's
 * document and the next open notice and stage it again (`stageFrame`).
 */
export const deleteExpired = async (
  env: Env,
  objects: readonly R2Object[],
  now: Date
): Promise<void> => {
  const isOld = (uploaded: Date): boolean =>
    now.getTime() - uploaded.getTime() > frameKeepMs;
  const mayGo = (kept: R2Object): boolean =>
    isOld(kept.uploaded) && (!isHeld(kept) || isSuperseded(kept.key));
  // Marked held as listed: never deleted, so not read again. One listed
  // unmarked may be held since, so is read again before it goes.
  const listedOld = objects.filter(mayGo);
  const stillOld = await Promise.all(
    listedOld.map(async ({ key }) => {
      const head = await env.FILES.head(key);
      return head !== null && mayGo(head) ? [key] : [];
    })
  );
  const keys = stillOld.flat();
  if (keys.length > 0) {
    await env.FILES.delete(keys);
  }
};

/**
 * Deletes staged builds' manifests and modules last staged more than
 * `frameKeepMs` before `now`, from the clock: in code, not a bucket rule,
 * so it runs wherever core does. One page of one prefix a run, at most
 * `sweepBatch` objects, from where the last run stopped; once a prefix is
 * done, the next run starts the other. Full while a page is left before
 * both prefixes were read through once more.
 */
export const sweepPageFrames = async (env: Env, now: Date): Promise<Swept> => {
  const stored = await env.FILES.get(sweepKey);
  const parsed = sweepStateSchema.safeParse(
    stored === null ? undefined : await stored.json()
  );
  const state = parsed.success ? parsed.data : { prefix: 0 };
  const prefix = sweptPrefixes[state.prefix] ?? framesPrefix;
  const listed = await env.FILES.list({
    prefix,
    limit: sweepBatch,
    // Each one's mark, so one held is read no further (`deleteExpired`).
    include: ["customMetadata"],
    ...(state.cursor === undefined ? {} : { cursor: state.cursor }),
  });
  await deleteExpired(env, listed.objects, now);
  const next = listed.truncated
    ? { prefix: state.prefix, cursor: listed.cursor }
    : { prefix: (state.prefix + 1) % sweptPrefixes.length };
  await env.FILES.put(sweepKey, JSON.stringify(next));
  return {
    done: listed.objects.length,
    full: listed.truncated || next.prefix !== 0,
  };
};
