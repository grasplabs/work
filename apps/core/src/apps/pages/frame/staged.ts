import { sha256Hex } from "@grasp-os/shared/encoding";
import { canonicalJson } from "@grasp-os/shared/json";
import { log } from "@grasp-os/shared/log";
import { isPackageAssetType, packageAssetOf } from "@grasp-os/shared/packages";
import type { PackageAssetType } from "@grasp-os/shared/packages";
import { z } from "zod";

import { frameObjectMaxBytes } from "./builds.ts";
import { macPattern, manifestPurpose, isValidMac } from "./macs.ts";

// Where a preview's staged builds are kept, and how their manifests are read
// back (staging.ts puts them there).

/**
 * How long a frame of a preview may still load a build it was handed once the
 * preview let go of it (apps/drafts/preview-results.ts).
 */
export const previewAccessMs = 60 * 60 * 1000;

/**
 * The scope every frame of App `app`'s preview that takes its draft's
 * writes shares (`previewFrame`).
 */
export const previewScope = async (app: string): Promise<string> =>
  await sha256Hex(canonicalJson(["preview", app]));

/**
 * Where App `app`'s preview of its draft is staged, for a frame of
 * `artifact`, a build of the draft: the scope its modules are kept in,
 * and the artifact its frame is staged under. The App's, never a
 * viewer's: every builder previews the one draft, so each build is staged
 * once, whoever opens it first, and served to every builder from there
 * (`stageFrame`). One that takes the draft's writes (`updates`) keeps them
 * in a scope shared by every such frame of it and every write; one that
 * doesn't, a version opened read-only, in one of its own build alone, so
 * its policy's directory holds nothing of the draft's other writes. The
 * build's own artifact is a hash of its code alone, the same for every App
 * with the same code: its frame here names the App.
 */
export const previewFrame = async (
  app: string,
  artifact: string,
  { updates }: { updates: boolean }
): Promise<{ scope: string; artifact: string }> => {
  const shared = await previewScope(app);
  if (!updates) {
    const own = await sha256Hex(canonicalJson([artifact, shared, "version"]));
    return { scope: own, artifact: own };
  }
  return {
    scope: shared,
    artifact: await sha256Hex(canonicalJson([artifact, shared])),
  };
};

const hashPattern = /^[0-9a-f]{64}$/u;

/** A package file's type that no module is (`packageFileTypes`). */
const packageAssetTypeSchema = z.custom<PackageAssetType>(
  (value) => typeof value === "string" && isPackageAssetType(value)
);

/**
 * Whether one of `packages`' addresses is also one of the App's modules'
 * (`app`, by flat name): both are imported at `/<scope>/<address>.js`, the
 * import map pointing a package's at where core serves it, so one would
 * stand in for the other.
 */
export const sharesAnAddress = (
  app: Record<string, string>,
  packages: Record<string, unknown>
): boolean => Object.values(app).some((hash) => Object.hasOwn(packages, hash));

/**
 * What core keeps of a preview's build for its frame: its App modules by
 * name, as the addresses they are kept under in `scope`, and the kit's
 * files it loads (`FrameCode.kit`).
 */
const frameManifestSchema = z
  .strictObject({
    entry: z.string(),
    runtime: z.string(),
    css: z.string(),
    /** Where its App modules are kept: its artifact, or its preview's. */
    scope: z.string().regex(hashPattern),
    kit: z.record(z.string(), z.string().regex(hashPattern)),
    lazyKit: z.array(z.string().regex(hashPattern)),
    app: z.record(z.string(), z.string().regex(hashPattern)),
    /** Each App module's Subresource Integrity, by its address. */
    integrity: z.record(z.string(), z.string().startsWith("sha384-")),
    /**
     * The files of the App's approved packages it loads, by address,
     * never copied into its scope: the SHA-256 of each one's bytes, which
     * core and the browser check them against (`sha256Integrity`), read
     * from core's copy of the builder's (packages/files.ts), and, for a
     * module alone, core's MAC naming it so for this App and scope
     * (`packageSubject`), which its address carries (`packageFileName`).
     */
    packages: z.record(
      z.string().regex(hashPattern),
      z
        .strictObject({
          sha256: z.string().regex(hashPattern),
          mac: z.string().regex(macPattern).optional(),
          /** What it is, where it is no module (`packageFileTypes`): served at its SHA-256 (`packageAssetResponse`), by its mark's MAC. */
          type: packageAssetTypeSchema.optional(),
        })
        .refine(({ mac, type }) => (mac === undefined) !== (type === undefined))
    ),
    /**
     * What its page loads as it starts, by address, which its document
     * asks for as it opens (`preloadAddresses`): App modules of `app`, and
     * entries of `packages`. Never one only an `import()` reaches, nor
     * what a package's entry imports.
     */
    preload: z.array(z.string().regex(hashPattern)),
    /** The approved graph its packages are of: what a revocation of it stops. */
    packageGraph: z.string().regex(hashPattern).optional(),
    /**
     * Where the manifest of its packages is kept, as its build read it
     * (apps/versions/builds.ts `WithManifest`): what a file of them found gone
     * forgets, so the builder puts them again (`dropManifestListing`).
     */
    packagesManifest: z.string().optional(),
  })
  .refine(
    ({ entry, kit, lazyKit, app, integrity, packages, preload }) =>
      Object.hasOwn(app, entry) &&
      Object.values(app).every((hash) => Object.hasOwn(integrity, hash)) &&
      lazyKit.every((file) => Object.values(kit).includes(file)) &&
      !sharesAnAddress(app, packages) &&
      preload.every(
        (address) =>
          Object.values(app).includes(address) ||
          packages[address]?.mac !== undefined
      )
  );

export type FrameManifest = z.infer<typeof frameManifestSchema>;

export const framesPrefix = "page-frames/";
export const modulesPrefix = "page-modules/";

/**
 * The format of a staged manifest (`frameManifestSchema`) and of what its
 * modules' MACs cover (`moduleSubject`), in its key: a manifest staged in
 * another format is under another key, so no open finds it, and the build
 * is staged again in this one rather than read as a manifest it isn't.
 * Raised with each change of either; `12` stages a preview's builds alone.
 * What is left under an older key goes with the sweep (`sweepPageFrames`),
 * held for a preview's scope (`heldMark`) or not, as nothing reads it
 * again.
 */
const frameManifestFormat = 12;

/** How the key of every manifest of the current format ends. */
export const frameKeySuffix = `.v${frameManifestFormat}.json`;

export const frameKey = (artifact: string): string =>
  `${framesPrefix}${artifact}${frameKeySuffix}`;

export const moduleKey = (scope: string, hash: string): string =>
  `${modulesPrefix}${scope}/${hash}.js`;

/** Where the mark of a build's package file of `type` that is no module is kept in `scope` (`packageAssetResponse`). */
export const packageAssetKey = (
  scope: string,
  sha256: string,
  type: PackageAssetType
): string => `${modulesPrefix}${scope}/${packageAssetOf(sha256, type)}`;

/** The manifest `stored` holds, read from R2 at `key`, as `storedManifest` says. */
const manifestOf = async (
  env: Env,
  stored: R2ObjectBody,
  key: string,
  artifact: string
): Promise<FrameManifest | null> => {
  // Larger than core stages: not read.
  const tooLarge = stored.size > frameObjectMaxBytes;
  if (tooLarge) {
    await stored.body.cancel();
  }
  const text = tooLarge ? "" : await stored.text();
  const parsed = frameManifestSchema.safeParse(
    !tooLarge &&
      (await isValidMac(
        env,
        manifestPurpose,
        [artifact, text],
        stored.customMetadata?.mac
      ))
      ? JSON.parse(text)
      : undefined
  );
  if (!parsed.success) {
    log.error("page_frame.manifest_corrupt", { artifact });
    await env.FILES.delete(key);
    return null;
  }
  return parsed.data;
};

/**
 * The manifest kept at `key` for the build of `artifact`: undefined when
 * none is there, null when one is that core didn't stage so (logged, and
 * gone, so the page's next open stages the build again).
 */
export const storedManifest = async (
  env: Env,
  key: string,
  artifact: string
): Promise<FrameManifest | null | undefined> => {
  const stored = await env.FILES.get(key);
  return stored === null
    ? undefined
    : await manifestOf(env, stored, key, artifact);
};
