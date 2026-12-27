import {
  kitFileBrotli,
  kitFileCode,
  kitFiles,
  kitPreviewFiles,
  unbrotli,
} from "@grasp-os/compiler";
import { dependencyErrors } from "@grasp-os/shared/dependencies";
import {
  fromBase64Url,
  fromHex,
  sha256Hex,
  sha256HexOfBytes,
  toBase64,
  toBase64Url,
} from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { appIdSchema } from "@grasp-os/shared/ids";
import { canonicalJson } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { log } from "@grasp-os/shared/log";
import {
  isPackageAssetType,
  packageAssetOf,
  packageFileTypes,
} from "@grasp-os/shared/packages";
import type {
  LoadedPackageFile,
  PackageAssetType,
  PackageFileType,
} from "@grasp-os/shared/packages";
import {
  pageErrors,
  pageKitPath,
  pageLanguageOf,
  pageModulePath,
} from "@grasp-os/shared/pages";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { jsonOf } from "@grasp-os/shared/request-body";
import { sharedRun } from "@grasp-os/shared/shared-runs";
import type { SharedRun } from "@grasp-os/shared/shared-runs";
import { parse as parseImports } from "es-module-lexer/js";
import { z } from "zod";

import bootstrap from "#frame-bootstrap";

import type { Swept } from "../../clock/cleanup.ts";
import {
  inertAppPolicy,
  inertSvgPolicy,
  pageFramePolicy,
} from "../../http/security-headers.ts";
import {
  hasSha256,
  packageFileKey,
  packageFilesVouchMs,
} from "../../packages/files.ts";
import { derivedHmacKey } from "../../platform/derived-keys.ts";
import { appPreview } from "../../platform/durable-objects.ts";
import { allInOrder } from "../../platform/in-order.ts";
import { heldMark, isHeld } from "../versions/build-cache.ts";
import { bundlesRevoked } from "../versions/release-in-force.ts";
import type { FileStatus, ServedFrom } from "../versions/release-in-force.ts";
import { artifactKey, generationsOf } from "../versions/sealed-artifacts.ts";

// The document an App's page runs in, and the only code it can run.
//
// The frontend frames it from the App's own address (addresses.ts),
// an origin of its own apart from Grasp's, at `/_grasp/open?code=…`
// (address-route.ts), with a one-time code core handed it with the build
// (rpc.ts, apps/drafts/preview-rpc.ts): the only way to a document. It is
// served with a policy of its own (`pageFramePolicy`), because a `srcdoc`
// or `data:` frame inherits the policy of the page around it; only a
// document loaded over the network gets its own.
//
// That policy names every script the build may run, and nothing else:
// this document's own two inline scripts (the import map and the
// bootstrap, frame/bootstrap.ts) by their hashes, the build's App modules by the
// directory core serves them from on the App's address,
// `/_app/<scope>/`, where core serves exactly the bytes it staged for that
// App's preview, or that the App's release sealed, and the kit's by the
// directory core serves its files from,
// `/_kit/` (`kitFileResponse`). No `'unsafe-inline'`, no `data:` or
// `blob:` script, no eval. So no script comes from anywhere but the build
// or the kit, even when the build's own code lets it in: HTML an App's
// server sends that the page renders (an `onerror` attribute, a
// `<script>`), a module the page imports from a string (`import("data:…")`,
// or the address of another build's module), `eval` or `new Function`, a
// second import map. The build core opened, by its hash, is then what the
// frame's own realm runs.
//
// Two things run code put together as the page runs, beside it, for the
// packages that need them (http/security-headers.ts): a worker started from a
// `blob:` address, and WebAssembly. So a change to the App's
// server can change what those run, not only the data the page shows: the
// build's hash doesn't pin the code they run. What it costs is that audit
// property, not the boundary. Neither reaches further than the page can
// (http/security-headers.ts says why), and App code nobody reviewed could
// already interpret anything it was sent.
//
// A source ending in `/` matches every path under it (CSP3), so the
// policy stays a few sources, a few hundred bytes, however many modules
// and kit files a build loads. The App's directory allows exactly what
// naming each module would, because it holds one build's code and nothing
// else, and never changes. The kit's allows any file of the kit's, which
// is no more: each is the platform's own code, public and the same for
// every App and organisation. How a looser `script-src` could be abused,
// and what closes each way:
//
// - Another App's build, another version's (an older one, say), or another
//   App's preview: each is its own scope, served on its own App's address
//   alone: a published build's is its artifact, a hash of its code, a
//   preview's a hash of its App (`previewFrame`). A preview's module is
//   served only with core's MAC over its App, scope, address and bytes
//   (`signMac`), so nothing is served under a directory but what was
//   staged for it; a published build's only at a name carrying core's MAC
//   over its App, scope, SHA-256, address and the generation of the
//   release's artifact holding it, and only while a release of the App
//   in force holds that artifact (`releasedModuleResponse`).
// - Code put under the kit's directory: core serves there only this
//   release's kit files, from its static assets, which only a deploy
//   writes, and files of an older release's kit it archived from a build
//   it staged, under its MAC (`archiveKitFiles`); bytes written to the
//   bucket under a name of their own hash, without core's secret, are
//   refused (`archivedKitFile`). The import map still names each file
//   the frame loads with its SHA-256.
// - A draft's other writes, in a frame of one version of it opened
//   read-only: the draft's writes share their preview's scope, so a frame
//   that takes no updates is staged under a scope of its own build alone
//   (`previewFrame`), and core frames a build in a shared scope only to
//   take its updates.
// - A file of the App's packages: served under `/_app/<scope>/` only at
//   the address core's MAC names it by, for that App, scope, SHA-256 and
//   package graph (`packageFileResponse`), read from where core keeps it
//   and checked against that SHA-256. A person's files (an upload, an
//   App's or a run's file): never under `/_app/`.
// - A stylesheet of the App's packages, and a font, image, sound, video
//   or WebAssembly file one of them points at (`url("./<sha256>.woff2")`,
//   `new URL("<sha256>.wasm", import.meta.url)`): pointed at by the
//   SHA-256 of its bytes alone, relative to what points at it, as its
//   bytes are the same for every App and can name no MAC. So a preview's
//   build stages, in its scope, a mark naming each such file, under core's
//   MAC over the App, scope, SHA-256, type and graph, and core serves one
//   only where its mark is (`packageAssetResponse`); a published build's
//   only while a release of the App in force seals that very build and
//   keeps the file at a path of its type (`releasedAssetResponse`). Each
//   is served as what
//   its type says and nothing else (`packageFileTypes`: never a document),
//   never sniffed, under `inertAppPolicy` (an SVG under `inertSvgPolicy`,
//   which takes its inline styles alone): an SVG opened on its own runs
//   nothing and fetches nothing. The policy loads stylesheets, fonts, images and media from
//   the App's directory alone (http/security-headers.ts), so a package's
//   `url(https://…)` or `@import` of elsewhere loads nothing.
// - A path that the browser matches as under a directory but core reads
//   as another (`%2e%2e/`, `..%2F`, an escaped `\`): the URL parser makes
//   `%2e%2e` a `..` and resolves it before the policy sees it, and core
//   answers every other path under `/_app/` that isn't exactly a module's
//   address with a 404 (`modulePath`), never another module, and every
//   other path under `/_kit/` that isn't exactly a file's
//   (`kitFileAddress`).
// - A redirect, which browsers match on the host alone: nothing under
//   `/_app/` or `/_kit/` redirects, a 404 or 403 included.
//
// It starts in two stages (@grasp-os/shared/pages): the bootstrap says
// it listens, with the `load` its address carries; the runtime says the
// page has mounted. The page waits ten seconds for each and stops the
// frame otherwise (page-host.ts). Only the first message from the page
// that names this load and this build counts, so nothing can restart it
// later; the page in turn talks to the first frame document only.

/** What a frame runs of one page, as core built it. */
export interface FrameCode {
  /** The module to render: its default export is the page. */
  entry: string;
  /** The kit module that renders it (@grasp-os/runtime/page). */
  runtime: string;
  /**
   * The App's modules, by flat name, each importing the others by address
   * (@grasp-os/compiler's module-addresses.ts).
   */
  modules: Record<string, string>;
  /** Each of `modules`' address, by flat name. */
  addresses: Record<string, string>;
  /**
   * The files of the App's approved packages the modules load, by
   * address, with the SHA-256 and size of their bytes: never their code,
   * which is kept apart by that SHA-256 (packages/files.ts), or among a
   * release's artifacts, and served from there (`packageFileResponse`),
   * checked by core and the browser against it.
   */
  packages: Record<string, LoadedPackageFile>;
  /** The approved graph `packages` are of: what a revocation of it stops. */
  packageGraph?: string;
  /**
   * The kit's files the App's modules need (@grasp-os/compiler's
   * `KitFiles`): each kit module's flat name its frame's import map names,
   * by the file that holds it, the hash of its bytes. Every name of a file
   * it loads, not only those it imports; a preview's, every name of the
   * kit (apps/versions/builds.ts `kitOfClosure`): its update may import any of
   * them, which its import map, fixed once it loaded, must already name.
   */
  kit: Record<string, string>;
  /**
   * The code of each of `kit`'s files the App's modules load, by its name,
   * as this release has it: archived as the build's frame opens, so it
   * loads after this release too (`archiveKitFiles`); a release seals
   * each as an artifact of its own (apps/versions/releases.ts). A preview's
   * `kit` names more files than it loads; those it doesn't are this release's.
   */
  kitCode: Record<string, string>;
  /**
   * Of `kit`'s files, those only an `import()` asks for, and a preview's
   * its pages don't load yet: never preloaded.
   */
  lazyKit: string[];
  css: string;
}

/**
 * A build as a release seals it (apps/versions/releases.ts): each App module by
 * the SHA-256 of its bytes, which the release keeps as an artifact of its
 * own, as it keeps each kit file the build loads; and what its page
 * loads as it starts (`preloadAddresses`), which its document asks for
 * as it opens.
 */
export interface SealedPages extends Omit<FrameCode, "modules" | "kitCode"> {
  modules: Record<string, string>;
  preload: string[];
}

/** What a build's artifact is the hash of (`pageArtifact`): its sealed form, but for what its code decides. */
export type ArtifactCode = Omit<SealedPages, "preload">;

/**
 * Where a release keeps its pages' build among its artifacts
 * (apps/versions/releases.ts): named by its artifact, what an admin approves
 * and what its frame's scope is, so whoever reads the manifest, as every open
 * does, knows which build the pages are without reading them; and each of its
 * App modules, by its address.
 */
export const sealedPagesPath = (artifact: string): string =>
  `page-builds/${artifact}.json`;

export const sealedChunkPath = (address: string): string =>
  `page-chunks/${address}.js`;

/**
 * Where a release keeps the files of its pages' approved packages of
 * `type` (apps/versions/releases.ts `packagePattern`), as a GLOB pattern.
 */
const sealedAssetPaths = (type: PackageAssetType): string =>
  `page-packages/*.${type}`;

/**
 * The kit files a build loads, and where their bytes are read when one
 * isn't archived (`archiveKitFiles`): a preview's own code, or a
 * release's artifacts.
 */
interface KitSource {
  files: readonly string[];
  bytesOf: (file: string) => Promise<ArrayBuffer | Uint8Array>;
}

// Who may load a build's modules: a person whose frame core opened, on the
// App's own address, by the cookie its one-time code was turned into
// (address-route.ts), checked against their Grasp session on every request.
// The App's address is its own origin, so the cookie is the App's alone,
// and no secret goes in an address: routers, proxies and traces log
// paths. A module's address is its content's hash, an immutable cache
// key and no secret.
//
// The kit's files are public (`kitFileResponse`): the platform's code, the
// same for every App and organisation, holding nothing of either, kept by
// any cache for a year under an address that is the hash of its bytes.
// Who may open which App, and every call of one, is decided as before; a
// file of the kit tells nobody anything.
//
// App modules are served by scope. A published build's is its artifact:
// its modules are read from its release's artifacts, never copied
// (`releasedModuleResponse`). A preview's are staged: one version of a
// draft opened read-only in a scope of its own build, and an App's
// preview (`previewFrame`) in one shared by every builder's frame of it
// that takes its draft's writes, and every write. A staged module is kept
// under its scope with core's MAC over its App, the scope, its address
// and its bytes, checked on serve (`pageModuleResponse`), so another
// App's, another scope's address, or bytes moved from one, reads nothing.

/**
 * How long a frame of a preview may still load a build it was handed once the
 * preview let go of it (apps/drafts/preview-results.ts).
 */
export const previewAccessMs = 60 * 60 * 1000;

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
  const shared = await sha256Hex(canonicalJson(["preview", app]));
  if (!updates) {
    const own = await sha256Hex(canonicalJson([artifact, shared, "version"]));
    return { scope: own, artifact: own };
  }
  return {
    scope: shared,
    artifact: await sha256Hex(canonicalJson([artifact, shared])),
  };
};

const encoder = new TextEncoder();

// What a frame runs is checked again each time core serves it, not only
// as core opened the build. A preview's build sits in R2 in between
// (`stageFrame`), and the code core hands a frame says which build may be
// opened, not what bytes R2 hands back: anyone who can write the bucket
// without core's secret could otherwise swap a module or a manifest, and
// the frame would run it with the App's data. So:
//
// - A module is served only with core's MAC over its App, its scope, its
//   address and its bytes (`signMac`): it can't be changed, or moved to
//   another App, address or scope, without core's secret.
// - A manifest is served only with core's MAC over it and the build it
//   is for: it can't be written, edited, or moved to another build either.
// - Either one that doesn't pass is refused, logged and deleted, so the
//   next open stages the build again.
//
// A published build is never staged: its document is made from its
// release as it opens, every artifact read checked against the SHA-256
// its manifest names (apps/versions/releases.ts `sealedPages`), and each module
// is served from the release's artifact of it, only when storage recorded it
// as that SHA-256 (`releasedFileResponse`), at a name core's MAC binds to
// the App, scope, SHA-256 and generation.
//
// On top of that, the import map names the sha384 of each module the
// frame loads first (`integrity`, Subresource Integrity), carried in the
// MAC'd manifest, so the browser checks the bytes it got too, whatever
// sits between core and it. Both, rather than SRI alone: a browser that
// doesn't read an import map's `integrity` ignores it, and SRI alone
// would let a tampered object sit in R2 until the build is staged again.
// The check on serve holds for every browser, so it is the one this
// relies on, and the only one for the modules a preview's frame loads
// later: the document names the integrity the manifest
// recorded as the build was staged, and reads no module for it, as core
// serves each module exactly as it staged it; an import map can't change once modules
// loaded, a second one only in Chromium, and that inline script would
// need a nonce the page's own code could read; a module the frame
// fetched itself and imported from a `blob:` address can't import
// another so, as no two modules that import each other can name each
// other's `blob:` address, and would need a loader of our own.
//
// A kit file is named by the SHA-256 of its bytes, and the MAC'd manifest
// names which the frame may load: the files its pages load, and for a
// preview every file of its release's kit. Core serves one from the release's own
// static assets, which only a deploy writes, only when its bytes hash to
// its name, checked once per isolate (`releaseKitFile`). An older
// release's file it
// serves from where it archived it (`archiveKitFiles`, which hashes each
// file before it puts it), only under core's MAC and only when its bytes
// hash to its name (`archivedKitFile`). The import map names each file's
// SHA-256 as its integrity, so the browser checks the bytes it got too.
// A file core can't serve so is a 404, and the frame's import of it
// fails: the page never starts, and its next open archives the file
// again (`stageFrame`). A preview's file its pages never loaded is never
// archived: once its release is gone, only an update could ask for it,
// built on a later release. The frame takes that update only if its map
// names every file of the update's kit (web's preview-updates.ts), so a
// file it asks for then is the later release's too, served from its
// assets; any other update starts the frame afresh on the later release.

const hashPattern = /^[0-9a-f]{64}$/u;

/** A MAC of core's, as `signMac` writes it: an HMAC-SHA-256, base64url. */
const macPattern = /^[\w-]{43}$/u;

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
const sharesAnAddress = (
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

type FrameManifest = z.infer<typeof frameManifestSchema>;

/** What a manifest's "staged in full" mark is for (`stageFrame`), as `manifestPurpose`. */
const stagedPurpose = "grasp-os page frame staged";

/** What the manifests' MAC key is for: no other MAC of core's passes for one. */
const manifestPurpose = "grasp-os page frame manifest";

/** What the staged modules' MAC key is for, as `manifestPurpose`. */
const modulePurpose = "grasp-os page module";

/**
 * What the MAC key of a package file's address is for, as
 * `manifestPurpose`: a package file's MAC covers much what a module's does
 * (`packageSubject`), so under one key a MAC made for either would pass
 * for the other.
 */
const packagePurpose = "grasp-os page package file address";

/** What the MAC key of a staged mark of a package's file that is no module is for (`packageAssetResponse`), as `manifestPurpose`. */
const packageAssetPurpose = "grasp-os page package asset";

/** What the MAC key of a published build's App module's name is for (`releasedModuleName`), as `manifestPurpose`. */
const releasedModulePurpose = "grasp-os page released module";

/** A published build's App module, as its name names it (`releasedModuleName`). */
interface ReleasedModule {
  /** The SHA-256 of its bytes, which the release keeps them under. */
  sha256: string;
  /** The generation of the release's artifact holding them. */
  generation: string;
  /** Its address in the build, which its importers import it by. */
  address: string;
}

/**
 * What the MAC of a published build's App module's name covers
 * (`releasedModuleName`): whose App, the build's scope, its bytes'
 * SHA-256, the generation of the release's artifact holding them, and
 * its address, made without reading a byte. Under a key of its own
 * (`releasedModulePurpose`), never a staged module's or a package file's.
 */
const releasedModuleSubject = (
  app: string,
  scope: string,
  { sha256, generation, address }: ReleasedModule
): Json => [app, scope, sha256, generation, address];

/** Core's MAC under `purpose` over `subject` (canonical JSON), base64url. */
const signMac = async (
  env: Env,
  purpose: string,
  subject: Json
): Promise<string> => {
  const key = await derivedHmacKey(env, purpose, ["sign", "verify"]);
  return toBase64Url(
    new Uint8Array(
      await crypto.subtle.sign(
        "HMAC",
        key,
        encoder.encode(canonicalJson(subject))
      )
    )
  );
};

/**
 * Whether `mac` is core's under `purpose` over `subject`, spelled as
 * `signMac` spells it. The last of a MAC's 43 characters carries 2 bits
 * no byte holds, so 4 spellings decode to the same 32 bytes; only the one
 * `signMac` writes passes, so a file has one name, the one its import map
 * and integrity table name.
 */
const isValidMac = async (
  env: Env,
  purpose: string,
  subject: Json,
  mac: string | undefined
): Promise<boolean> => {
  if (mac?.length !== 43) {
    return false;
  }
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = fromBase64Url(mac);
  } catch {
    return false;
  }
  if (bytes.length !== 32 || toBase64Url(bytes) !== mac) {
    return false;
  }
  const key = await derivedHmacKey(env, purpose, ["sign", "verify"]);
  return await crypto.subtle.verify(
    "HMAC",
    key,
    bytes,
    encoder.encode(canonicalJson(subject))
  );
};

/** Whose a frame's file is: an App's, at its draft's address or its published one. */
interface ModuleOwner {
  app: string;
  draft: boolean;
}

/**
 * What a staged module's MAC covers: whose preview it is, where it is
 * kept, its bytes, and the approved package graph of the build that
 * staged it (`graph`, none for a build of no packages): what a revocation
 * of it stops as it is served (`pageModuleResponse`), read from the
 * module alone. Only a draft's builds are staged, and served on its
 * address alone.
 */
const moduleSubject = async (
  app: string,
  scope: string,
  hash: string,
  bytes: Uint8Array,
  graph: string | undefined
): Promise<Json> => [
  app,
  scope,
  hash,
  await sha256HexOfBytes(bytes),
  graph ?? null,
];

/**
 * The most bytes of one staged module, or of a build's manifest: no more
 * than everything one resource's builds may produce (`artifactBytes`).
 * Staging refuses a build with more, so serving reads nothing larger:
 * an object over it is refused by its size alone, before its body is
 * read, whoever wrote it.
 */
export const frameObjectMaxBytes = platformLimits.artifactBytes;

/** A build with a module or manifest over `frameObjectMaxBytes`. */
const oversizedBuild = (): Error =>
  pageErrors.create("page.build_failed", {
    reason: "The page's build has a module larger than one may be.",
  });

/**
 * A file's Subresource Integrity, by the SHA-256 of its bytes: a package
 * file's, a published build's module's, or a kit file's (whose name is
 * that SHA-256).
 */
const sha256Integrity = (sha256: string): string =>
  `sha256-${toBase64(fromHex(sha256) ?? new Uint8Array())}`;

/**
 * What the MAC of a package file's address covers (`packageFileName`):
 * whose frame loads it, at which of the App's addresses, in which scope
 * (as a module's, `moduleSubject`), its bytes by the SHA-256 its manifest
 * gives them, so it is made without reading them, the package graph it
 * is of, what a revocation of it stops as it is served, and where it is
 * kept: core's copy of the builder's (packages/files.ts), or, by its
 * generation, the release's artifact of it. Under a key of its own
 * (`packagePurpose`), never a module's.
 */
const packageSubject = (
  { app, draft }: ModuleOwner,
  scope: string,
  {
    sha256,
    graph,
    generation,
  }: { sha256: string; graph: string; generation: string | undefined }
): Json => [app, draft, scope, sha256, graph, generation ?? null];

/**
 * The name a package file is served under in its frame's scope
 * (`packageFilePath`): its SHA-256, its graph, the generation of the
 * release's artifact holding it, if it is one's, and core's MAC over
 * all of it (`packageSubject`). The import map points its address at it.
 */
const packageFileName = ({
  sha256,
  graph,
  generation,
  mac,
}: {
  sha256: string;
  graph: string;
  generation: string | undefined;
  mac: string;
}): string =>
  [sha256, graph, ...(generation === undefined ? [] : [generation]), mac].join(
    "."
  );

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

const framesPrefix = "page-frames/";
const modulesPrefix = "page-modules/";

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
const frameKeySuffix = `.v${frameManifestFormat}.json`;

export const frameKey = (artifact: string): string =>
  `${framesPrefix}${artifact}${frameKeySuffix}`;

const moduleKey = (scope: string, hash: string): string =>
  `${modulesPrefix}${scope}/${hash}.js`;

/**
 * `/_app/<scope>/<hash>.js`: one module, as a frame imports it on its App's
 * address. A preview's frame may put a number of its own before the hash
 * of one of its draft's own modules (`/<visit>/<hash>.js`): the same
 * module, at an address the frame hasn't evaluated yet, so it evaluates it
 * afresh (@grasp-os/runtime's preview-updates.ts); the modules it imports,
 * relative to it, are then evaluated afresh too. Never a package's file,
 * which is served at its name alone (`packageFilePath`).
 */
const modulePath = new RegExp(
  `^${pageModulePath}/(?<scope>[0-9a-f]{64})/(?:(?<visit>\\d{1,9})/)?(?<hash>[0-9a-f]{64})\\.js$`,
  "u"
);

/**
 * `/_app/<scope>/<name>.js`: a file of the App's packages, as its frame's
 * import map points its address at it (`packageFileName`), beside the
 * App's modules, so the frame's policy names no other directory and the
 * files it imports, relative to it, are at their addresses there too.
 * Never at a visit's: the import map names its integrity at this address
 * alone, so the browser checks it only here.
 */
const packageFilePath = new RegExp(
  `^${pageModulePath}/(?<scope>[0-9a-f]{64})/(?<sha256>[0-9a-f]{64})\\.(?<graph>[0-9a-f]{64})(?:\\.(?<generation>[0-9a-f-]{1,64}))?\\.(?<mac>[\\w-]{43})\\.js$`,
  "u"
);

/**
 * `/_app/<scope>/<sha256>.<type>`: a stylesheet of the App's packages, or
 * a file one of them points at, as a stylesheet or module of them points
 * at it relative to itself (`packageAssetOf`), served where its build
 * staged a mark of it (`packageAssetResponse`).
 */
const packageAssetPath = new RegExp(
  `^${pageModulePath}/(?<scope>[0-9a-f]{64})/(?<sha256>[0-9a-f]{64})\\.(?<type>[a-z0-9]{1,8})$`,
  "u"
);

/** Where the mark of a build's package file of `type` that is no module is kept in `scope` (`packageAssetResponse`). */
const packageAssetKey = (
  scope: string,
  sha256: string,
  type: PackageAssetType
): string => `${modulesPrefix}${scope}/${packageAssetOf(sha256, type)}`;

/**
 * What the MAC of a preview's package file's mark covers
 * (`packageAssetKey`): whose preview, its scope, the file's SHA-256, its
 * graph, and its type, which says what it is served as.
 */
const packageAssetSubject = (
  app: string,
  scope: string,
  { sha256, graph, type }: { sha256: string; graph: string; type: string }
): Json => [app, scope, sha256, graph, type];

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
  const { scope } = await previewFrame(app, "", { updates: true });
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
  const { scope } = await previewFrame(app, "", { updates: true });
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
 * lands after the staging ended (apps/drafts/preview.ts deletes what one left).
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
 * Where a published build's file is kept: the generation of its release's
 * artifact of it (apps/versions/releases.ts `sealedPages`), which no sweep of
 * the builder's files takes. A preview's package files are core's copy of the
 * builder's (packages/files.ts).
 */
type ReleasedGeneration = (sha256: string) => Promise<string>;

/** A file of the App's packages a build loads, as its frame names it (`namedPackageFiles`). */
interface NamedPackageFile {
  sha256: string;
  /** Where its release keeps it, for a published build's. */
  generation?: string;
  /** Core's MAC naming a module (`packageSubject`). */
  mac?: string;
  /** What it is, where it is no module. */
  type?: PackageAssetType;
}

/** The files of the App's packages a build loads, by address (`namedPackageFiles`). */
type NamedPackageFiles = Record<string, NamedPackageFile>;

/**
 * `packages`, the files of the App's approved packages a build loads, as
 * its manifest names them (`frameManifestSchema`): each by the SHA-256 of
 * its bytes, the generation of the release's artifact holding it
 * (`generation`, a published build's), and core's MAC over whose frame
 * loads it, in which scope, and those (`packageSubject`), made without
 * reading a byte. Nothing of them is copied or written: each is served
 * from where it is kept as a frame asks for it (`packageFileResponse`).
 */
const namedPackageFiles = async (
  env: Env,
  packages: FrameCode["packages"],
  owner: ModuleOwner,
  scope: string,
  {
    graph,
    generation,
  }: { graph: string | undefined; generation: ReleasedGeneration | undefined }
): Promise<NamedPackageFiles> => {
  const files = Object.entries(packages);
  if (files.some(([, { size }]) => size > frameObjectMaxBytes)) {
    throw oversizedBuild();
  }
  return Object.fromEntries(
    await Promise.all(
      files.map(async ([address, { sha256, type }]) => {
        const kept = await generation?.(sha256);
        // A module alone is imported by a name with a MAC: one that is no
        // module is served by its mark's (`stagePackageAssets`).
        const named =
          type === undefined
            ? {
                mac: await signMac(
                  env,
                  packagePurpose,
                  packageSubject(owner, scope, {
                    sha256,
                    graph: graph ?? "",
                    generation: kept,
                  })
                ),
              }
            : { type };
        return [
          address,
          {
            sha256,
            ...(kept === undefined ? {} : { generation: kept }),
            ...named,
          },
        ] as const;
      })
    )
  );
};

/**
 * `code`'s package files as App `app`'s preview's frames in `scope` load
 * them (`namedPackageFiles`): named once a build, for its manifest
 * (`stageFrame`'s `named`) and for the updates its frames take alike
 * (`packageFileNames`).
 */
export const previewPackageFiles = async (
  env: Env,
  code: Pick<FrameCode, "packages" | "packageGraph">,
  app: string,
  scope: string
): Promise<NamedPackageFiles> =>
  await namedPackageFiles(env, code.packages, { app, draft: true }, scope, {
    graph: code.packageGraph,
    generation: undefined,
  });

/**
 * The name each of `named`, a build's package files of graph `graph`
 * (`previewPackageFiles`), is served under, by its address
 * (`packageFileName`): what the frame's import map points each address
 * at, and what an update a preview's frame takes must name alike
 * (apps/drafts/preview-build.ts `refreshOf`). Its modules alone: the rest are
 * served at their SHA-256 (`packageAssetResponse`), never imported by address.
 */
export const packageFileNames = (
  named: NamedPackageFiles,
  graph: string | undefined
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(named).flatMap(([address, { sha256, generation, mac }]) =>
      mac === undefined
        ? []
        : [
            [
              address,
              packageFileName({ sha256, graph: graph ?? "", generation, mac }),
            ],
          ]
    )
  );

/**
 * `css`, a build's own CSS, after the stylesheets of its packages, `named`
 * (`namedPackageFiles`), each imported from where its frame in `scope`
 * is served it (`packageAssetResponse`), once each, in the order its
 * build names them as its imports reach them (the compiler's
 * `packageFilesFor`), never re-sorted by their bytes' hash:
 * the page's CSS, as its frame's document and every update its preview's
 * frame takes puts it in place (`pageFrameResponse`,
 * apps/drafts/preview-build.ts `refreshOf`), so a stylesheet a build no longer
 * has goes with the CSS that imported it. The page's own comes last, so it wins
 * a tie. Imported as a page loads any stylesheet: the frame refuses any
 * `<link>` with an address (frame/bootstrap.ts).
 */
export const pageCss = (
  named: NamedPackageFiles,
  scope: string,
  css: string
): string =>
  [
    ...new Set(
      Object.values(named)
        .filter(({ type }) => type === "css")
        .map(({ sha256 }) => sha256)
    ),
  ]
    .map(
      (sha256) =>
        `@import url("${pageModulePath}/${scope}/${packageAssetOf(sha256, "css")}");\n`
    )
    .join("") + css;

/** Where core serves each of the kit's files: `/_kit/<hash>.js`. */
const kitFileAddress = new RegExp(
  `^${pageKitPath}/(?<file>[0-9a-f]{64})\\.js$`,
  "u"
);

/** Where core keeps the kit's files of releases since gone (`archiveKitFiles`), in its bucket. */
const kitArchiveKey = (file: string): string => `kit-files/${file}.js`;

/** What an archived kit file's MAC is for (`archiveKitFiles`), as `manifestPurpose`. */
const kitFilePurpose = "grasp-os kit file";

/** Every file of this release's kits, the preview kit's too: served from its static assets. */
const releaseKitFiles = async (assets: Fetcher): Promise<Set<string>> => {
  const [kit, preview] = await Promise.all([
    kitFiles(assets),
    kitPreviewFiles(assets),
  ]);
  return new Set([
    ...Object.values(kit.files),
    ...Object.values(preview.files),
  ]);
};

/** This release's kit files this isolate has archived (`archiveKitFiles`). */
const kitArchived = new Set<string>();

/**
 * Those of `files`, kit files a build loads, that aren't archived as
 * `archiveKitFiles` archives them, each with where and under which MAC
 * it would be, and whether it is this release's: by one `head` each, but
 * for this release's files this isolate found archived already
 * (`kitArchived`), which it remembers.
 */
const unarchivedKitFiles = async (
  env: Env,
  files: readonly string[]
): Promise<{ file: string; key: string; mac: string; released: boolean }[]> => {
  const release = await releaseKitFiles(env.ASSETS);
  const found = await Promise.all(
    files
      .filter((file) => !(release.has(file) && kitArchived.has(file)))
      .map(async (file) => {
        const key = kitArchiveKey(file);
        const mac = await signMac(env, kitFilePurpose, file);
        const kept = await env.FILES.head(key);
        if (kept?.customMetadata?.mac !== mac) {
          return [{ file, key, mac, released: release.has(file) }];
        }
        if (release.has(file)) {
          kitArchived.add(file);
        }
        return [];
      })
  );
  return found.flat();
};

/**
 * Keeps the kit's files a build loads (`kit.files`) where core serves
 * them from once another release runs (`kitFileResponse`): a frame of the
 * build open across a deploy loads one on demand from there, and so does
 * a version sealed on this release, or a draft's last build, which opens
 * at once while the next release builds it again. In the organisation's
 * own bucket, under the hash of their bytes (checked before each is put)
 * and core's MAC over that name, and never deleted: each release adds the
 * few files that changed, of a kit of a few MB.
 *
 * Run at every open of a build (`stageFrame`, `publishedFrameResponse`),
 * so an archived file gone or refused (`archivedKitFile`) is put again from
 * where the build keeps it (`kit.bytesOf`): a file of this release's,
 * served from its static assets until the next, once per isolate; an
 * older release's, whose frame loads it from here, by one `head` each
 * time.
 */
const archiveKitFiles = async (env: Env, kit: KitSource): Promise<void> => {
  const unarchived = await unarchivedKitFiles(env, kit.files);
  await allInOrder(
    unarchived.map(async ({ file, key, mac, released }) => {
      const bytes = await kit.bytesOf(file);
      if ((await sha256HexOfBytes(bytes)) !== file) {
        throw new Error(`The kit's file ${file} holds other bytes.`);
      }
      await env.FILES.put(key, bytes, { customMetadata: { mac } });
      if (released) {
        kitArchived.add(file);
      }
    })
  );
};

/**
 * The kit's file `file` as core archived it (`archiveKitFiles`): only
 * under core's MAC over its name, and only bytes whose SHA-256 is that
 * name, so nothing else is ever served at its address. Anything else is
 * logged and deleted; the next open of a build that loads it archives it
 * again.
 */
const archivedKitFile = async (
  env: Env,
  file: string
): Promise<ArrayBuffer | undefined> => {
  const key = kitArchiveKey(file);
  const kept = await env.FILES.get(key);
  if (kept === null) {
    return undefined;
  }
  const bytes =
    kept.size > frameObjectMaxBytes ? undefined : await kept.arrayBuffer();
  if (bytes === undefined) {
    await kept.body.cancel();
  }
  if (
    bytes !== undefined &&
    (await isValidMac(env, kitFilePurpose, file, kept.customMetadata?.mac)) &&
    (await sha256HexOfBytes(new Uint8Array(bytes))) === file
  ) {
    return bytes;
  }
  log.error("page_frame.kit_file_corrupt", { file });
  await env.FILES.delete(key);
  return undefined;
};

/** This release's kit files whose bytes this isolate found to hash to their name (`releaseKitFile`). */
const kitChecked = new Set<string>();

/**
 * This release's kit file `file`, from its static assets: undefined when
 * they have none, null when their bytes don't hash to its name (logged),
 * checked once per isolate. A deploy writes them alone, so other bytes
 * there are a broken deploy, never served for a year.
 */
const releaseKitFile = async (
  assets: Fetcher,
  file: string
): Promise<ArrayBuffer | null | undefined> => {
  const code = await kitFileCode(assets, file);
  if (code === undefined || kitChecked.has(file)) {
    return code;
  }
  if ((await sha256HexOfBytes(new Uint8Array(code))) !== file) {
    log.error("page_frame.kit_file_corrupt", { file, kept: "assets" });
    return null;
  }
  kitChecked.add(file);
  return code;
};

/**
 * This release's kit files whose Brotli copy (`kitFileBrotli`) this
 * isolate checked, by name: true when it decompresses to the bytes the
 * name is the hash of, and is served from then on; false when it doesn't
 * or the release has none, logged once, and never asked for again.
 */
const kitBrotliChecked = new Map<string, boolean>();

/**
 * Whether `compressed` decompresses, no further than any file core
 * serves, to the bytes kit file name `file` is the hash of.
 */
const isBrotliOf = async (
  compressed: ArrayBuffer,
  file: string
): Promise<boolean> => {
  try {
    const bytes = unbrotli(new Uint8Array(compressed), frameObjectMaxBytes);
    return (await sha256HexOfBytes(bytes)) === file;
  } catch {
    return false;
  }
};

/**
 * The Brotli copy of kit file `file` (`kitFileBrotli`), unchecked, only
 * for one of this release's, null when the release has none; undefined
 * for one not this release's, and when the static assets failed to
 * answer (the listing or the copy), which the next request asks again. It
 * never throws: a copy only saves bytes, and never stops the plain file
 * being served.
 */
const uncheckedKitBrotli = async (
  assets: Fetcher,
  file: string
): Promise<ArrayBuffer | null | undefined> => {
  try {
    // Only this release's files have a Brotli copy. Asked first, it also keeps
    // `kitBrotliChecked` to this release's few files: any name of 64 hex
    // digits would otherwise add an entry for the isolate's life.
    const release = await releaseKitFiles(assets);
    return release.has(file) ? await kitFileBrotli(assets, file) : undefined;
  } catch {
    return undefined;
  }
};

/**
 * This release's kit file `file` as the release compressed it with
 * Brotli (`uncheckedKitBrotli`): undefined when there is none to serve, for a
 * copy that isn't its bytes compressed or is missing (`kitBrotliChecked`).
 * Checked as `releaseKitFile` checks the file: the static assets serve it
 * as their platform decides, and a copy decoded or altered on the way
 * would be cached for a year as code no browser can read.
 */
const releaseKitFileBrotli = async (
  assets: Fetcher,
  file: string
): Promise<ArrayBuffer | undefined> => {
  if (kitBrotliChecked.get(file) === false) {
    return undefined;
  }
  const compressed = await uncheckedKitBrotli(assets, file);
  if (compressed === undefined) {
    return undefined;
  }
  // Concurrent first requests for a file each check it, and log a bad
  // one: a decompression and a hash of about 2 ms at most, less than a
  // request sharing another's work waits (shared-runs.ts polls from 5 ms).
  const checked = kitBrotliChecked.get(file);
  if (checked === undefined) {
    const valid = compressed !== null && (await isBrotliOf(compressed, file));
    kitBrotliChecked.set(file, valid);
    if (!valid) {
      log.error("page_frame.kit_file_corrupt", { file, kept: "assets-brotli" });
      return undefined;
    }
  }
  return checked === false ? undefined : (compressed ?? undefined);
};

/**
 * One coding of an `Accept-Encoding` header, lowercased, and its weight
 * (RFC 9110 12.5.3): a token, then `;q=` and a qvalue, if weighed.
 */
const acceptedCoding =
  /^(?<coding>[!#$%&'*+.^_`|~0-9a-z-]+)[\t ]*(?:;[\t ]*q=(?<weight>0(?:\.\d{0,3})?|1(?:\.0{0,3})?))?$/u;

/**
 * Whether `request`'s client takes Brotli: `br`, or else `*`, at a weight
 * above 0 in its `Accept-Encoding`; not without the header, as identity
 * is always taken. Behind Cloudflare's edge the header may be the edge's
 * own, which then decodes for a client that takes no Brotli ("Content
 * compression", Cloudflare's Speed docs).
 */
const acceptsBrotli = (request: Request): boolean => {
  const header = request.headers.get("accept-encoding") ?? "";
  const weights = new Map(
    header.split(",").flatMap((part) => {
      const { coding, weight = "1" } =
        acceptedCoding.exec(part.trim().toLowerCase())?.groups ?? {};
      return coding === undefined ? [] : [[coding, Number(weight)] as const];
    })
  );
  return (weights.get("br") ?? weights.get("*") ?? 0) > 0;
};

/** A year, as long as caches keep anything. */
const kitFileMaxAge = 365 * 24 * 60 * 60;

/** How core serves each of the kit's files, compressed or not. */
const kitFileHeaders = {
  "content-type": "text/javascript; charset=utf-8",
  "cache-control": `public, max-age=${kitFileMaxAge}, immutable`,
  // Kept apart by whose request it answered: an App's address answers a
  // kit file only to its own frame (address-route.ts `isOwn`), so no shared
  // cache may answer another site's ask with the copy its own frame got,
  // nor a service worker's script fetch (`Service-Worker: script`) with
  // the copy a module import got.
  vary: "accept-encoding, sec-fetch-site, service-worker",
};

/**
 * A file of the kit, as a frame imports it (`/_kit/<hash>.js`), or null
 * when the path isn't under the kit's: this release's from its static
 * assets, an older release's from where it was kept
 * (`archivedKitFile`). Public and kept for a year, by any cache: its
 * address is the hash of its bytes, and it holds the platform's code,
 * the same for every App and organisation. Every other path under the
 * kit's is a 404 no cache keeps.
 *
 * Served by core, not by the static assets directly: a deployment in a
 * dispatch namespace answers its static files `max-age=0` (http/frontend.ts
 * `cacheControlOf`), whether its assets would answer such a path without
 * starting core there isn't known, and an older release's file isn't
 * among them anyway. On-prem, core answers the same way, over its assets
 * Worker (on-prem/assets.ts).
 *
 * This release's files go as it compressed them to a client that takes
 * Brotli (`releaseKitFileBrotli`), sent as they are (`encodeBody`), never
 * compressed again; the browser checks their integrity against the bytes
 * it decodes.
 */
export const kitFileResponse = async (
  env: Env,
  request: Request
): Promise<Response | null> => {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(`${pageKitPath}/`)) {
    return null;
  }
  const file = kitFileAddress.exec(url.pathname)?.groups?.file;
  const compressed =
    file === undefined || !acceptsBrotli(request)
      ? undefined
      : await releaseKitFileBrotli(env.ASSETS, file);
  if (compressed !== undefined) {
    return new Response(compressed, {
      headers: { ...kitFileHeaders, "content-encoding": "br" },
      encodeBody: "manual",
    });
  }
  const released =
    file === undefined ? undefined : await releaseKitFile(env.ASSETS, file);
  const code =
    file === undefined || released === null
      ? undefined
      : (released ?? (await archivedKitFile(env, file)));
  if (code === undefined) {
    return new Response("Not found", {
      status: 404,
      headers: { "cache-control": "no-store" },
    });
  }
  return new Response(code, { headers: kitFileHeaders });
};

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
 * What `code`'s page loads as it starts, by address, in the order first
 * reached: its entry's App module, and each App module and package entry
 * (of `packages`, its modules alone) one of those imports statically
 * (`import … from "./<address>.js"`, and `export … from`). A module only
 * an `import()` names stays lazy, as does what only it imports, and so do
 * the files a package's entry imports in turn, which only it names. Read
 * with the lexer the App's modules were addressed with (@grasp-os/shared's
 * module-addresses.ts).
 */
export const preloadAddresses = (
  {
    entry,
    modules,
    addresses,
  }: Pick<FrameCode, "entry" | "modules" | "addresses">,
  packages: Readonly<Record<string, { type?: string }>>
): string[] => {
  const codeAt = new Map(
    Object.entries(addresses).map(([name, address]) => [
      address,
      modules[name] ?? "",
    ])
  );
  const opens = (address: string): boolean =>
    codeAt.has(address) ||
    (Object.hasOwn(packages, address) && packages[address]?.type === undefined);
  const first = addresses[entry];
  const reached = new Set<string>(first === undefined ? [] : [first]);
  // Each address as it is reached: a Set's loop takes in what is added to
  // it as it goes. A package's entry has no code here, so nothing further.
  for (const address of reached) {
    const [imports] = parseImports(codeAt.get(address) ?? "");
    for (const { specifier, type } of imports) {
      const imported = /^\.\/(?<address>[0-9a-f]{64})\.js$/u.exec(
        specifier ?? ""
      )?.groups?.address;
      if (
        (type === "static" || type === "reexport-star") &&
        imported !== undefined &&
        opens(imported)
      ) {
        reached.add(imported);
      }
    }
  }
  return [...reached];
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
 * serve, as above). The modules go first, so a manifest is never there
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
    // never archived (see the threat model above).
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

/** What a refusal of each status says, unless it says more. */
const refusalTexts = {
  403: "Not allowed",
  404: "Not found",
  429: "Too many requests",
} as const;

/**
 * What core answers for a module it won't serve, or a frame it can't: no
 * cache keeps it, as the next open may repair it.
 */
const refused = (status: 403 | 404 | 429, text?: string): Response =>
  new Response(text ?? refusalTexts[status], {
    status,
    headers: {
      // Inert, whoever sends a frame to it (http/security-headers.ts).
      "content-security-policy": inertAppPolicy,
      "x-content-type-options": "nosniff",
      "cache-control": "no-store",
    },
  });

/**
 * A build's document or module refused as one of its packages was
 * revoked as harmful since it was staged, in the words a person reads.
 */
const harmfulPackage = (): Response =>
  refused(403, dependencyErrors.create("dependency.revoked").message);

/** The package graph a build is of, as the list `bundlesRevoked` reads: none for a build of no packages. */
const graphsOf = (graph: string | undefined): string[] =>
  graph === undefined ? [] : [graph];

/**
 * What was found gone, or not as core staged it, under a preview's
 * manifest: one of its App modules, by its address, or one of its package
 * files, by its SHA-256 and, for one that is no module, its type (none for
 * a module): only a manifest naming a file of that SHA-256 as that type
 * lists it.
 */
export type GoneFile =
  | { module: string }
  | { packageFile: string; type?: PackageAssetType };

/** A package file of SHA-256 `sha256` and `type` found gone (`GoneFile`): a module's names no type. */
const goneFileOf = (sha256: string, type: PackageFileType): GoneFile =>
  type === "js" ? { packageFile: sha256 } : { packageFile: sha256, type };

/**
 * Deletes the manifest at `key` when it lists `gone` and is App `app`'s,
 * so the next open of its build stages it again: one it doesn't list, or
 * another App's manifest, is left as it is, so nobody asking for a module
 * that was never there takes a build away from anyone. A package file it
 * lists deletes the manifest of its packages its build read first, so
 * the build of the next open, which the manifest's going lets begin,
 * asks the builder again, which puts the file again. Both deletes, one
 * after the other, change nothing when made again: every ask for the
 * file makes them.
 */
export const dropManifestListing = async (
  env: Env,
  key: string,
  gone: GoneFile,
  app?: string
): Promise<void> => {
  const manifest = await env.FILES.get(key);
  if (manifest === null) {
    return;
  }
  if (
    manifest.size > frameObjectMaxBytes ||
    (app !== undefined && manifest.customMetadata?.app !== app)
  ) {
    await manifest.body.cancel();
    return;
  }
  const listed = z
    .object({
      app: z.record(z.string(), z.string()),
      packages: z.record(
        z.string(),
        z.object({ sha256: z.string(), type: z.string().optional() })
      ),
      packagesManifest: z.string().optional(),
    })
    .safeParse(jsonOf(await manifest.text()));
  if (
    !listed.success ||
    !("module" in gone
      ? Object.values(listed.data.app).includes(gone.module)
      : Object.values(listed.data.packages).some(
          ({ sha256, type }) =>
            sha256 === gone.packageFile && type === gone.type
        ))
  ) {
    return;
  }
  if ("packageFile" in gone && listed.data.packagesManifest !== undefined) {
    // Thrown: the frame's manifest goes only once this one went.
    await env.FILES.delete(listed.data.packagesManifest);
  }
  await env.FILES.delete(key);
};

/**
 * Lets go of the manifest that stands for App `app`'s preview's file
 * `gone` in `scope`, which is gone or not as core staged it, so the next
 * open stages that build again rather than take the manifest for its
 * files (`stageFrame`). Where each kind of frame keeps its manifest: a
 * draft's version opened read-only, under its scope, which is its
 * artifact (`dropManifestListing`), only a manifest that lists the file,
 * and only the App's own; the preview of the draft as it is now, which
 * shares one scope among its builds, under the build its object keeps,
 * which the object lets go of when it lists the file (apps/drafts/preview.ts
 * `dropKeptFrame`), so its next open builds it again, the draft
 * unchanged.
 */
const dropManifestOf = async (
  env: Env,
  app: string,
  scope: string,
  gone: GoneFile
): Promise<void> => {
  const preview = await previewFrame(app, "", { updates: true });
  if (scope === preview.scope) {
    await appPreview(env, appIdSchema.parse(app)).dropKeptFrame(gone);
    return;
  }
  await dropManifestListing(env, frameKey(scope), gone, app);
};

/** Deletes App `app`'s preview's module at `key`, in `scope`, not as core staged it, and the manifest standing for it (`dropManifestOf`). */
const dropCorruptModule = async (
  env: Env,
  app: string,
  { scope, hash, key }: { scope: string; hash: string; key: string }
): Promise<void> => {
  await env.FILES.delete(key);
  await dropManifestOf(env, app, scope, { module: hash });
};

/** How a module is served. */
const moduleHeaders = {
  "content-type": "text/javascript; charset=utf-8",
  // Its address is its content, which never changes: kept a year, in
  // the browser's cache alone, never a shared one, so a second open of
  // the build asks for none of its modules again.
  "cache-control": "private, max-age=31536000, immutable",
};

/**
 * Who asks for a module of the App's address (address-route.ts). `ask` is
 * asked before anything is read from storage for the asker: `refused`
 * when they may not load the App's modules there, `limited` when they ask
 * more than they may (`App.admitRequest`), else where `from` stands,
 * `served` for none, read with who asks in one read. `mayDrop` says
 * whether one more file found gone or not as core staged it may let go
 * of the manifest standing for it now: counted, so asking for files that
 * aren't there over and over reads and drops nothing past what the person
 * may ask.
 */
export interface ModuleGate {
  readonly ask: (
    from?: ServedFrom,
    options?: { readonly admitFirst?: boolean }
  ) => Promise<FileStatus | "refused" | "limited">;
  readonly mayDrop: () => Promise<boolean>;
}

/** What answers an asker `ModuleGate` refused or limited. */
const gateRefusal = (verdict: "refused" | "limited"): Response =>
  refused(verdict === "limited" ? 429 : 403);

/**
 * `answer`, once `gate` lets its asker in; else what refuses them
 * (`gateRefusal`), nothing read for them.
 */
const whenAdmitted = async (
  gate: ModuleGate,
  answer: () => Promise<Response>,
  options?: { readonly admitFirst?: boolean }
): Promise<Response> => {
  const verdict = await gate.ask(undefined, options);
  return verdict === "refused" || verdict === "limited"
    ? gateRefusal(verdict)
    : await answer();
};

/**
 * A 404, once `gate` lets its asker in (`whenAdmitted`): nothing is read
 * for a path that names nothing core serves, and an uncached caller is
 * charged up front so bogus `/_app/*` probes never use the uncounted
 * module-burst lane.
 */
const admittedNotFound = async (gate: ModuleGate): Promise<Response> =>
  await whenAdmitted(gate, async () => await Promise.resolve(refused(404)), {
    admitFirst: true,
  });

/** Runs `drop`, letting go of what stands for a file gone, when `gate` lets one more go now (`mayDrop`). */
const dropIfAllowed = async (
  gate: ModuleGate,
  drop: () => Promise<void>
): Promise<void> => {
  if (await gate.mayDrop()) {
    await drop();
  }
};

/**
 * What a frame's ask for a file served as of `from` is answered while its
 * asker may not have it (`gate`) or it is out of force, as `gate` reads
 * it with who asks; undefined while it is served. Never once its graph is
 * revoked (`harmfulPackage`); a release's file only while a release of the
 * App in force holds it at that generation (apps/versions/release-in-force.ts
 * `fileStatusRead`): held at another now, or by none, it is a 404, and
 * the next open of the App's pages names where it is now.
 */
const outOfForce = async (
  gate: ModuleGate,
  from: ServedFrom
): Promise<Response | undefined> => {
  const standing = await gate.ask(from);
  if (standing === "refused" || standing === "limited") {
    return gateRefusal(standing);
  }
  if (standing === "revoked") {
    return harmfulPackage();
  }
  return standing === "served" ? undefined : refused(404);
};

/** How a file of the App's packages of `type` is served (`packageFileTypes`). */
const packageFileHeaders = (type: PackageFileType): Record<string, string> =>
  type === "js"
    ? moduleHeaders
    : {
        ...moduleHeaders,
        "content-type": packageFileTypes[type],
        // Shown as what it is, never a document of the App's address: an
        // SVG opened on its own runs nothing and fetches nothing, but
        // draws with its own inline styles, and none is read as another
        // type or by another origin.
        "content-security-policy":
          type === "svg" ? inertSvgPolicy : inertAppPolicy,
        "x-content-type-options": "nosniff",
        "cross-origin-resource-policy": "same-origin",
      };

/**
 * The release's artifact of SHA-256 `sha256` at `generation`, streamed as
 * `type` (`packageFileHeaders`), only when storage recorded it as that
 * SHA-256 and it is no larger than core serves; else a 404, logged. A
 * release's artifact is never deleted here. For an asker the gate let in,
 * to a file in force.
 */
const releasedFileResponse = async (
  env: Env,
  { sha256, generation }: { sha256: string; generation: string },
  type: PackageFileType
): Promise<Response> => {
  const kept = await env.FILES.get(artifactKey(sha256, generation));
  if (
    kept !== null &&
    kept.size <= frameObjectMaxBytes &&
    hasSha256(kept, sha256)
  ) {
    return new Response(kept.body, { headers: packageFileHeaders(type) });
  }
  await kept?.body.cancel();
  log.error("release.artifact_corrupt", { sha256, generation });
  return refused(404);
};

/**
 * App `app`'s preview's package file of SHA-256 `sha256`, a frame's in
 * `scope`, as `type`, from core's copy of the builder's, never copied,
 * when storage recorded it as that SHA-256. One gone or not its bytes is
 * a 404, logged, its frame's manifest dropped (`dropManifestOf`), so the
 * frame fails to start as any does and its "Try again" builds the draft
 * afresh, the builder putting the file again. For an asker the gate let
 * in, to a file in force.
 */
const builderFileResponse = async (
  env: Env,
  { app, scope, gate }: { app: string; scope: string; gate: ModuleGate },
  sha256: string,
  type: PackageFileType
): Promise<Response> => {
  const kept = await env.FILES.get(packageFileKey(sha256));
  if (
    kept !== null &&
    kept.size <= frameObjectMaxBytes &&
    hasSha256(kept, sha256)
  ) {
    return new Response(kept.body, { headers: packageFileHeaders(type) });
  }
  await kept?.body.cancel();
  if (kept === null) {
    log.error("packages.file_missing", { sha256 });
  } else {
    log.error("packages.file_corrupt", { sha256, bytes: kept.size });
    await env.FILES.delete(packageFileKey(sha256));
  }
  await dropIfAllowed(gate, async () => {
    await dropManifestOf(env, app, scope, goneFileOf(sha256, type));
  });
  return refused(404);
};

/**
 * The file of the App's packages at `url` (`packageFilePath`), as its
 * frame's import map points the file's address at it, or null when the
 * path isn't one's. Served only when core's MAC in its name is the one
 * core made for `owner`'s frame of that scope, SHA-256, graph and
 * generation (`packageSubject`), else a 404, nothing dropped; and only
 * while it is in force (`outOfForce`). Then streamed from where it is
 * kept, a preview's from core's copy of the builder's
 * (`builderFileResponse`), a published build's from its release's
 * artifact (`releasedFileResponse`), which the browser checks again
 * (`sha256Integrity`). Who asks is read with where the file stands, in
 * one read, before anything is read from storage (`ModuleGate`).
 */
const packageFileResponse = async (
  env: Env,
  owner: ModuleOwner,
  url: URL,
  gate: ModuleGate
): Promise<Response | null> => {
  const { scope, sha256, graph, generation, mac } =
    packageFilePath.exec(url.pathname)?.groups ?? {};
  if (
    scope === undefined ||
    sha256 === undefined ||
    graph === undefined ||
    mac === undefined
  ) {
    return null;
  }
  // A preview's are the builder's, a published build's its release's:
  // core names no other.
  if (
    url.href.includes("?") ||
    owner.draft !== (generation === undefined) ||
    !(await isValidMac(
      env,
      packagePurpose,
      packageSubject(owner, scope, { sha256, graph, generation }),
      mac
    ))
  ) {
    return await admittedNotFound(gate);
  }
  const released =
    generation === undefined ? undefined : { sha256, generation };
  const out = await outOfForce(
    gate,
    released === undefined
      ? { graph }
      : { graph, released: { ...released, pages: sealedPagesPath(scope) } }
  );
  if (out !== undefined) {
    return out;
  }
  return released === undefined
    ? await builderFileResponse(
        env,
        { app: owner.app, scope, gate },
        sha256,
        "js"
      )
    : await releasedFileResponse(env, released, "js");
};

/**
 * `/_app/<scope>/<sha256>.<generation>.<address>.<mac>.js`: one of a
 * published build's App modules, as its frame's import map points the
 * module's address at it (`releasedModuleName`): its SHA-256, the
 * generation of the release's artifact holding it (`sdk_artifacts`, 32
 * hex digits), its address, and core's MAC over those, the App and the
 * scope. Never a package file's name (`packageFilePath`), whose second
 * part is a graph's 64.
 */
const releasedModulePath = new RegExp(
  `^${pageModulePath}/(?<scope>[0-9a-f]{64})/(?<sha256>[0-9a-f]{64})\\.(?<generation>[0-9a-f]{32})\\.(?<address>[0-9a-f]{64})\\.(?<mac>[\\w-]{43})\\.js$`,
  "u"
);

/**
 * The published build's App module at `url` (`releasedModulePath`) of App
 * `app`, or null when the path isn't one's: only under core's MAC naming
 * it for that App, scope, SHA-256, generation and address
 * (`releasedModuleSubject`), else a 404; and only while a release of the
 * App in force holds it at that generation (`outOfForce`), its release's
 * graphs standing for it. Then streamed from the release's artifact
 * (`releasedFileResponse`), which the browser checks again against the
 * integrity its document names. Who asks is read with where it stands,
 * in one read, before anything is read from storage (`ModuleGate`).
 */
const releasedModuleResponse = async (
  env: Env,
  app: string,
  url: URL,
  gate: ModuleGate
): Promise<Response | null> => {
  const { scope, sha256, generation, address, mac } =
    releasedModulePath.exec(url.pathname)?.groups ?? {};
  if (
    scope === undefined ||
    sha256 === undefined ||
    generation === undefined ||
    address === undefined ||
    mac === undefined
  ) {
    return null;
  }
  if (
    url.href.includes("?") ||
    !(await isValidMac(
      env,
      releasedModulePurpose,
      releasedModuleSubject(app, scope, { sha256, generation, address }),
      mac
    ))
  ) {
    return await admittedNotFound(gate);
  }
  const released = { sha256, generation };
  return (
    (await outOfForce(gate, {
      released: { ...released, pages: sealedPagesPath(scope) },
    })) ?? (await releasedFileResponse(env, released, "js"))
  );
};

/** The most bytes a package file's mark holds: none (`stagePackageAssets`). */
const packageAssetMarkMaxBytes = 0;

/**
 * App `app`'s preview's file of its packages at `url` that is no module
 * (`packageAssetPath`), as a stylesheet or module of its build points at
 * it, or null when the path isn't one's. Served only where its build
 * staged a mark of it for the App's preview in that scope, under core's
 * MAC (`stagePackageAssets`), else a 404: a mark missing, as the sweep
 * takes one, or not as core staged it, which is deleted, drops the
 * manifest that names the file (`dropManifestOf`), so the next open
 * stages the build again. Then served from core's copy of the builder's
 * (`builderFileResponse`), as its type, inert, while its graph is in
 * force. For an asker `gate` let in already (`pageModuleResponse`).
 */
const packageAssetResponse = async (
  env: Env,
  app: string,
  url: URL,
  gate: ModuleGate
): Promise<Response | null> => {
  const { scope, sha256, type } =
    packageAssetPath.exec(url.pathname)?.groups ?? {};
  if (
    scope === undefined ||
    sha256 === undefined ||
    type === undefined ||
    !isPackageAssetType(type)
  ) {
    return null;
  }
  if (url.href.includes("?")) {
    return refused(404);
  }
  const key = packageAssetKey(scope, sha256, type);
  const mark = await env.FILES.head(key);
  if (mark === null) {
    await dropIfAllowed(gate, async () => {
      await dropManifestOf(env, app, scope, { packageFile: sha256, type });
    });
    return refused(404);
  }
  if (mark.customMetadata?.app !== app) {
    // Another App's, or none's: left as it is.
    return refused(404);
  }
  const { graph = "", mac = "" } = mark.customMetadata;
  if (
    mark.size > packageAssetMarkMaxBytes ||
    !(await isValidMac(
      env,
      packageAssetPurpose,
      packageAssetSubject(app, scope, { sha256, graph, type }),
      mac
    ))
  ) {
    // Not what core staged here: never served. Gone, and the build's
    // manifest with it, so the next open stages the build again.
    log.error("page_frame.package_asset_corrupt", { sha256 });
    await env.FILES.delete(key);
    await dropIfAllowed(gate, async () => {
      await dropManifestOf(env, app, scope, { packageFile: sha256, type });
    });
    return refused(404);
  }
  return (
    (await outOfForce(gate, { graph })) ??
    (await builderFileResponse(env, { app, scope, gate }, sha256, type))
  );
};

/**
 * The published build's file of its packages at `url` that is no module
 * (`packageAssetPath`), as a stylesheet or module of the build points at
 * it by its SHA-256 alone, or null when the path isn't one's. Served only
 * while a release of the App in force seals the very page build whose
 * scope it is asked in (`sealedPagesPath`) and keeps the file among its
 * pages' package files as that type (`sealedAssetPaths`), as its manifest
 * names them, read with who asks in one read (`ModuleGate`); then from
 * the release's artifact of it (`releasedFileResponse`), as its type,
 * inert. Nothing is staged for it.
 */
const releasedAssetResponse = async (
  env: Env,
  url: URL,
  gate: ModuleGate
): Promise<Response | null> => {
  const { scope, sha256, type } =
    packageAssetPath.exec(url.pathname)?.groups ?? {};
  if (
    scope === undefined ||
    sha256 === undefined ||
    type === undefined ||
    !isPackageAssetType(type)
  ) {
    return null;
  }
  if (url.href.includes("?")) {
    return await admittedNotFound(gate);
  }
  const out = await outOfForce(gate, {
    asset: {
      sha256,
      pages: sealedPagesPath(scope),
      paths: sealedAssetPaths(type),
    },
  });
  if (out !== undefined) {
    return out;
  }
  const generations = await generationsOf(env, [sha256]);
  const generation = generations.get(sha256);
  if (generation === undefined) {
    log.error("release.artifact_corrupt", { sha256 });
    return refused(404);
  }
  return await releasedFileResponse(env, { sha256, generation }, type);
};

/**
 * App `app`'s preview's own module at `url`, as `pageModuleResponse`
 * answers it, for an asker `gate` let in already.
 */
const appModuleResponse = async (
  env: Env,
  app: string,
  url: URL,
  gate: ModuleGate
): Promise<Response> => {
  const { scope, hash } = modulePath.exec(url.pathname)?.groups ?? {};
  if (scope === undefined || hash === undefined) {
    // Under the modules' path but no module's address: nothing, rather
    // than anything else core answers.
    return refused(404);
  }
  // Every address a module is served at is one the frame's import map
  // names, or one of the draft's own modules, whose bytes are checked
  // here: with a query, even an empty one, it is another to the browser,
  // which then checks nothing.
  if (url.href.includes("?")) {
    return refused(404);
  }
  const key = moduleKey(scope, hash);
  const module = await env.FILES.get(key);
  if (module === null) {
    // Swept from under a manifest that still stands for it (the sweep
    // can't delete only what is old): the build's manifest goes too, so
    // the next open stages the build again.
    await dropIfAllowed(gate, async () => {
      await dropManifestOf(env, app, scope, { module: hash });
    });
    return refused(404);
  }
  if (module.customMetadata?.app !== app) {
    // Another App's, or none's: not read, and left as it is.
    await module.body.cancel();
    return refused(404);
  }
  if (module.size > frameObjectMaxBytes) {
    // Larger than core stages: not read.
    await module.body.cancel();
    log.error("page_frame.module_corrupt", { hash, bytes: module.size });
    await dropIfAllowed(gate, async () => {
      await dropCorruptModule(env, app, { scope, hash, key });
    });
    return refused(404);
  }
  const { graph } = module.customMetadata;
  // Of a build whose package graph was revoked since: refused, whatever
  // else it is. A graph that isn't core's fails the MAC below.
  const standing = graph === undefined ? "served" : await gate.ask({ graph });
  if (standing !== "served") {
    await module.body.cancel();
    return standing === "refused" || standing === "limited"
      ? gateRefusal(standing)
      : harmfulPackage();
  }
  const bytes = new Uint8Array(await module.arrayBuffer());
  if (
    !(await isValidMac(
      env,
      modulePurpose,
      await moduleSubject(app, scope, hash, bytes, graph),
      module.customMetadata.mac
    ))
  ) {
    // Not what core staged here: never served. Gone, and the build's
    // manifest with it, so the next open stages the build again.
    log.error("page_frame.module_corrupt", { hash });
    await dropIfAllowed(gate, async () => {
      await dropCorruptModule(env, app, { scope, hash, key });
    });
    return refused(404);
  }
  return new Response(bytes, { headers: moduleHeaders });
};

/** Whether `url` has the shape of a draft module or package asset (and no query string). */
const isDraftModuleOrAssetUrl = (url: URL): boolean => {
  if (url.href.includes("?")) {
    return false;
  }
  const asset = packageAssetPath.exec(url.pathname)?.groups;
  if (asset?.type !== undefined && isPackageAssetType(asset.type)) {
    return true;
  }
  return modulePath.test(url.pathname);
};

/**
 * App `app`'s file at `url`, as its frame imports it on the App's own
 * address (address-route.ts), its draft's (`draft`) or its published one, or
 * null when the path isn't under the App modules' path.
 *
 * On the draft's address, a preview's build, as core staged it: only bytes
 * core's MAC says it kept there for that App. One staged for another App
 * is a 404 and stays as it is, so no App's frame can delete another's;
 * one of the App's own that isn't as core staged it is deleted
 * (`dropCorruptModule`), and so is the manifest of one that is missing. One of
 * a build whose package graph (in its MAC, `moduleSubject`) was revoked
 * since is refused, in the words a person reads (`harmfulPackage`).
 *
 * On the published address, a release's: its App modules
 * (`releasedModuleResponse`) and package files (`packageFileResponse`) at
 * names core's MAC binds to them, its packages' other files where the
 * release says they are (`releasedAssetResponse`), each read from the
 * release's artifact of it while a release of the App in force holds it.
 * Nothing is staged, dropped or deleted there.
 *
 * Who asks is decided by `gate` before anything is read from storage for
 * them, whatever the address: one it refuses gets a 403 (one that asks
 * more than it may a 429), and nothing is read, deleted, dropped or
 * served. A file whose name says where it stands is read with who asks,
 * in one read; any other is read once the asker is in. A file gone drops
 * what stands for it only as often as `gate` lets it (`mayDrop`).
 */
export const pageModuleResponse = async (
  env: Env,
  owner: ModuleOwner,
  url: URL,
  gate: ModuleGate
): Promise<Response | null> => {
  if (!url.pathname.startsWith(`${pageModulePath}/`)) {
    return null;
  }
  if (!owner.draft) {
    return (
      (await releasedModuleResponse(env, owner.app, url, gate)) ??
      (await packageFileResponse(env, owner, url, gate)) ??
      (await releasedAssetResponse(env, url, gate)) ??
      (await admittedNotFound(gate))
    );
  }
  const packaged = await packageFileResponse(env, owner, url, gate);
  if (packaged !== null) {
    return packaged;
  }
  if (!isDraftModuleOrAssetUrl(url)) {
    return await admittedNotFound(gate);
  }
  return await whenAdmitted(
    gate,
    async () =>
      (await packageAssetResponse(env, owner.app, url, gate)) ??
      (await appModuleResponse(env, owner.app, url, gate))
  );
};

// The script that starts the page, before any code of the page's runs:
// frame/bootstrap.ts, which core's build bundles into one function
// (build-frame-bootstrap.ts). It says there how it keeps the page from
// making a document of its own, following a link or reaching WebRTC,
// how it tells the page the person's acts, and which files a page saves
// itself. The document holds it inline, by its hash in the policy, and
// what core says of the document as JSON beside it (`#page`), which it
// reads once and takes out.

/** `value` as an HTML attribute's quoted text. */
const htmlAttribute = (value: string): string =>
  value
    .replaceAll("&", "&amp;")
    .replaceAll('"', "&quot;")
    .replaceAll("<", "&lt;");

/**
 * The document's links that ask for every module of the build at once,
 * as the document is read, rather than each only once the module
 * importing it has loaded: a page's tree of imports is many levels deep,
 * each level a round trip. Each is asked for as its import asks for it,
 * by the same address, so the import finds it loaded, under the same
 * policy (`script-src`), checked against the same integrity. The
 * bootstrap removes them before any of the page's code runs.
 */
const preloadLinks = (
  modules: readonly { address: string; integrity: string }[]
): string =>
  modules
    .map(
      ({ address, integrity }) =>
        `<link rel="modulepreload" href="${htmlAttribute(address)}" integrity="${htmlAttribute(integrity)}" />`
    )
    .join("\n    ");

/** The log line of a frame's document served, so a slow open can be told. */
const logServed = (
  preview: boolean,
  modules: number,
  started: number
): void => {
  log.info("page_frame.served", {
    kind: preview ? "preview" : "published",
    modules,
    ms: Date.now() - started,
  });
};

/**
 * `value` as JSON to put between `<script>` tags: a `<` would let the
 * text end the element, so each is written as the escape JSON reads the
 * same.
 */
const scriptJson = (value: unknown): string =>
  JSON.stringify(value).replaceAll("<", "\\u003c");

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

/** A CSP hash source for an inline script with exactly `text`. */
const hashSource = async (text: string): Promise<string> => {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(text))
  );
  return `'sha256-${btoa(String.fromCodePoint(...digest))}'`;
};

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
const storedManifest = async (
  env: Env,
  key: string,
  artifact: string
): Promise<FrameManifest | null | undefined> => {
  const stored = await env.FILES.get(key);
  return stored === null
    ? undefined
    : await manifestOf(env, stored, key, artifact);
};

/** What a frame's document names of the kit: its import map's names, its files, and its policy's sources. */
interface FrameKit {
  imports: Record<string, string>;
  files: { address: string; integrity: string; preload: boolean }[];
  scripts: string[];
}

/**
 * The kit's files of `manifest`, each at its own address on `origin`
 * (`kitFileResponse`), with its hash for integrity; the policy names the
 * directory they are served from (see the top), and the document asks for
 * all but those only an `import()` does.
 */
const kitOf = (
  origin: string,
  { kit, lazyKit }: Pick<FrameManifest, "kit" | "lazyKit">
): FrameKit => {
  const lazy = new Set(lazyKit);
  const directory = `${origin}${pageKitPath}/`;
  const addressOf = (file: string): string => `${directory}${file}.js`;
  const files = [...new Set(Object.values(kit))].map((file) => ({
    address: addressOf(file),
    integrity: sha256Integrity(file),
    preload: !lazy.has(file),
  }));
  return {
    imports: Object.fromEntries(
      Object.entries(kit).map(([name, file]) => [name, addressOf(file)])
    ),
    files,
    scripts: [directory],
  };
};

/** Which build a frame's document runs, for whom, and where (address-route.ts). */
export interface FrameDocument {
  /** Whose build it is. */
  app: string;
  /** The App's address: its origin, which the document's addresses are on. */
  origin: string;
  /** Grasp's own origin, the only one that may frame it and talk to it. */
  host: string;
  /** What the build is kept under: a preview's staged artifact (`stageFrame`), a published build's own. */
  frame: string;
  /** What the page knows the build by, which the frame says back as it mounts. */
  artifact: string;
  /** Framed to take the draft's updates: a preview of the draft as it is now. */
  updates: boolean;
  /** Whether the App's address is its draft's: only a preview's build opens there, and only there. */
  draft: boolean;
  /**
   * Whether the open carried the cookie of the session its code is for:
   * the frame runs at once, without entering (address-route.ts).
   */
  entered: boolean;
  /**
   * What its open handed it to show as it enters (address-route.ts): its
   * start-up script's alone. None for an entered open.
   */
  binding?: string;
  /**
   * This person's session's mark at this address (address-route.ts
   * `tabMarkOf`): what the start-up script keeps in its tab's
   * `sessionStorage` once it forgot what the tab kept there for anyone
   * else, so an entered open forgets it again in a tab the mark isn't in.
   */
  mark: string;
  /**
   * Core's mark of the build and what its calls run on (address-route.ts
   * `frameMarkOf`), which the runtime names with each of them: none for
   * a build that calls nothing.
   */
  build?: string;
  /** The page's language (its `lang`). */
  language: string;
}

/**
 * The document of an App's address's page that forgets (address-route.ts):
 * the frame's own start-up script, every lock of it in place before
 * anything else runs, told to forget what the address kept and say so to
 * Grasp's page (`host`), and nothing else: no build, no App code, no
 * script or connection of its own. The one document of the address's
 * origin besides a frame's own, and the same script.
 */
export const forgetDocument = async (host: string): Promise<Response> => {
  const page = scriptJson({ forget: true, host });
  const html = `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <script type="application/json" id="page">${page}</script>
    <script>${bootstrap}</script>
  </head>
  <body></body>
</html>
`;
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": pageFramePolicy({
        inline: [await hashSource(bootstrap)],
        ancestor: host,
      }),
      "cache-control": "no-store",
      "x-dns-prefetch-control": "off",
    },
  });
};

/** One of a build's App modules as its frame's document names it. */
interface FrameModule {
  /** Its address (module-addresses.ts), which the modules import it by. */
  address: string;
  /** The name it is served under: its address, or for a published build's the name core's MAC binds (`releasedModuleName`). */
  served: string;
  integrity: string;
}

/** What a frame's document runs, as a preview's manifest or a release's sealed pages say it. */
interface FramePlan {
  /** Where its App modules are served: `/_app/<scope>/` on the App's address. */
  scope: string;
  /** The name the module the frame renders is served under. */
  entry: string;
  runtime: string;
  /** Its CSS as the frame puts it in place (`pageCss`). */
  css: string;
  kit: Record<string, string>;
  lazyKit: string[];
  modules: FrameModule[];
  packages: NamedPackageFiles;
  /** What its page loads as it starts, by address (`preloadAddresses`): what its document preloads. */
  preload: string[];
  packageGraph?: string;
  /** A preview's build: only its policy takes the draft's updates. */
  preview: boolean;
}

/**
 * The document of `document`'s frame running `plan`, under a policy that
 * runs that build's modules and nothing else; core sets its other headers
 * with everyone else's. The kit's files come in its import map, by the
 * flat names of the modules they hold, and the page's module by the name
 * it is served under. Its policy names the App's directory and the kit's,
 * on the App's own address.
 */
const frameResponse = async (
  document: FrameDocument,
  plan: FramePlan,
  started: number
): Promise<Response> => {
  const { origin } = document;
  const kit = kitOf(origin, plan);
  const appDirectory = `${origin}${pageModulePath}/${plan.scope}/`;
  // Each imported at its address, which the import map points at the
  // name it is served under where the two differ (a published build's).
  const app = plan.modules.map(({ address, served, integrity }) => ({
    file: address,
    imported: `${appDirectory}${address}.js`,
    address: `${appDirectory}${served}.js`,
    integrity,
  }));
  // Loaded as the App's modules import them: a package's files its pages
  // never reach (a chart type, a language) stay unasked. Each is imported
  // at its address beside the App's modules, relative to the module
  // importing it, which the import map points at the name core serves it
  // under there (`packageFileResponse`).
  const packages = Object.entries(plan.packages).flatMap(
    ([address, { sha256, generation, mac }]) =>
      mac === undefined
        ? []
        : [
            {
              file: address,
              imported: `${appDirectory}${address}.js`,
              address: `${appDirectory}${packageFileName({
                sha256,
                graph: plan.packageGraph ?? "",
                generation,
                mac,
              })}.js`,
              integrity: sha256Integrity(sha256),
            },
          ]
  );
  // Asked for as the document opens: what its page loads as it starts,
  // its App modules and the packages' entries they import statically, at
  // the address the import map points each at, which the browser loads it
  // from. The rest (a lazy route's chunk, what only it imports) stay
  // unasked until imported. Each once, by the address it is loaded from:
  // two of the packages' files of the same bytes are served at one
  // (`packageFileName`).
  const preloadSet = new Set(plan.preload);
  const appPreloads = [
    ...new Map(
      [...app, ...packages]
        .filter(({ file }) => preloadSet.has(file))
        .map(({ address, integrity: hash }) => [
          address,
          { address, integrity: hash },
        ])
    ).values(),
  ];
  // Keyed by the address a module resolves to, as the browser matches it:
  // the App's modules import each other relative to their own, and its
  // packages' files too, mapped, which the browser checks against their
  // SHA-256.
  const integrity: Record<string, string> = Object.fromEntries(
    [...kit.files, ...app, ...packages].map(({ address, integrity: hash }) => [
      address,
      hash,
    ])
  );
  const importMap = scriptJson({
    imports: {
      ...kit.imports,
      ...Object.fromEntries(
        [...app, ...packages].flatMap(({ imported, address }) =>
          imported === address ? [] : [[imported, address]]
        )
      ),
    },
    integrity,
  });
  // What the document asks for as it is read: the files the page loads,
  // the build's own only once it has the address's cookie (an entered
  // open), or else from the bootstrap once it entered: a module asked for
  // without it would fail, and the document keep the failure.
  const kitPreloads = kit.files.filter(({ preload }) => preload);
  const documentPreloads = document.entered
    ? [...kitPreloads, ...appPreloads]
    : kitPreloads;
  const preloadTags = preloadLinks(documentPreloads);
  const page = scriptJson({
    artifact: document.artifact,
    entry: `${appDirectory}${plan.entry}.js`,
    runtime: plan.runtime,
    css: plan.css,
    // A preview's build alone takes an App's card picture's second port.
    preview: plan.preview,
    host: document.host,
    entered: document.entered,
    ...(document.binding === undefined ? {} : { binding: document.binding }),
    mark: document.mark,
    ...(document.build === undefined ? {} : { build: document.build }),
    preload: document.entered ? [] : appPreloads,
  });
  // The document's own inline scripts by hash, the App's modules by the
  // directory that holds them and nothing else, and the kit's files by
  // theirs (see the top).
  const inline = [await hashSource(bootstrap), await hashSource(importMap)];
  const directories = [...kit.scripts, appDirectory];
  // The page's language, one it speaks or English: never text of the
  // page's own in the document.
  const language = pageLanguageOf(document.language);
  const html = `<!doctype html>
<html lang="${language}">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="color-scheme" content="light dark" />
    <title>Page</title>
    <script type="importmap">${importMap}</script>
    ${preloadTags}
    <script type="application/json" id="page">${page}</script>
    <script>${bootstrap}</script>
  </head>
  <body></body>
</html>
`;
  logServed(plan.preview, documentPreloads.length, started);
  return new Response(html, {
    headers: {
      "content-type": "text/html; charset=utf-8",
      "content-security-policy": pageFramePolicy({
        inline,
        directories,
        files: appDirectory,
        ancestor: document.host,
      }),
      // Never kept, not even to revalidate: it is opened once, with a code
      // used up as it is, and each open checks the build again.
      "cache-control": "no-store",
      // No name a page writes is looked up ahead of time: a lookup is a
      // packet to whoever answers for that name.
      "x-dns-prefetch-control": "off",
    },
  });
};

/**
 * The frame's document of the preview's build `document.frame` names, on
 * the draft's address, as core staged it (`stageFrame`). A build core
 * never staged (no manifest) or no longer serves gets a document that
 * runs nothing (`frameResponse` otherwise).
 */
export const pageFrameResponse = async (
  env: Env,
  document: FrameDocument
): Promise<Response> => {
  const started = Date.now();
  const { frame } = document;
  if (!document.draft) {
    // A published build is never staged (`publishedFrameResponse`).
    return refused(404);
  }
  const manifest = await storedManifest(env, frameKey(frame), frame);
  if (manifest === undefined || manifest === null) {
    // None, or not one core staged for this build: it runs nothing.
    return refused(404);
  }
  if (manifest.scope !== frame && !document.updates) {
    // Its modules sit in a scope shared with other builds (a preview's,
    // every write of its draft): a policy naming that directory would run
    // them too, so only a frame taking the draft's updates is served it.
    return refused(403);
  }
  // A build that bundles approved packages revoked as malware since runs
  // nothing, and isn't served.
  if (await bundlesRevoked(env, graphsOf(manifest.packageGraph))) {
    return harmfulPackage();
  }
  return await frameResponse(
    document,
    {
      scope: manifest.scope,
      entry: manifest.app[manifest.entry] ?? "",
      runtime: manifest.runtime,
      css: pageCss(manifest.packages, manifest.scope, manifest.css),
      kit: manifest.kit,
      lazyKit: manifest.lazyKit,
      modules: Object.values(manifest.app).map((hash) => ({
        address: hash,
        served: hash,
        integrity: manifest.integrity[hash] ?? "",
      })),
      packages: manifest.packages,
      preload: manifest.preload,
      ...(manifest.packageGraph === undefined
        ? {}
        : { packageGraph: manifest.packageGraph }),
      preview: true,
    },
    started
  );
};

/**
 * A published build as its release keeps it (apps/versions/releases.ts
 * `sealedPages`), not read yet.
 */
export interface PublishedPages {
  /** The build's artifact, which its frame's scope is. */
  artifact: string;
  /** The addresses of the pages in this release (`ReleaseManifest.pages`). */
  pages: readonly string[];
  /** Its sealed pages, read and checked against the release. */
  read: () => Promise<SealedPages>;
  /** A kit file it loads, from the release's artifact of it. */
  kitFile: (file: string) => Promise<ArrayBuffer | Uint8Array>;
  /** Where the release keeps the file of `sha256`: its artifact's generation. */
  generation: ReleasedGeneration;
}

/**
 * The name a published build's App module is served under in `scope`
 * (`releasedModulePath`): its SHA-256, the generation of its release's
 * artifact of it, its address, and core's MAC over those, the App and the
 * scope (`releasedModuleSubject`). The import map points its address at
 * it: two modules of the same bytes have names of their own, so each is
 * a module of its own, as in a preview.
 */
const releasedModuleName = async (
  env: Env,
  app: string,
  scope: string,
  released: ReleasedModule
): Promise<string> =>
  [
    released.sha256,
    released.generation,
    released.address,
    await signMac(
      env,
      releasedModulePurpose,
      releasedModuleSubject(app, scope, released)
    ),
  ].join(".");

/** What `published`'s frame runs (`publishedFrameResponse`), its kit's files archived first. */
const publishedPlan = async (
  env: Env,
  { app, frame }: FrameDocument,
  published: PublishedPages
): Promise<FramePlan> => {
  if (frame !== published.artifact) {
    throw pageErrors.create("page.not_found");
  }
  const code = await published.read();
  const scope = published.artifact;
  if (sharesAnAddress(code.addresses, code.packages)) {
    // Never one in another's place in its import map: a build no compile
    // makes, so core's own fault.
    log.error("page_frame.address_shared", { artifact: scope });
    throw pageErrors.create("page.not_found");
  }
  const [, modules, packages] = await Promise.all([
    archiveKitFiles(env, {
      files: [...new Set(Object.values(code.kit))],
      bytesOf: published.kitFile,
    }),
    Promise.all(
      Object.entries(code.modules).map(async ([name, sha256]) => {
        const address = code.addresses[name] ?? "";
        const released = {
          sha256,
          generation: await published.generation(sha256),
          address,
        };
        return {
          address,
          served: await releasedModuleName(env, app, scope, released),
          integrity: sha256Integrity(sha256),
        };
      })
    ),
    namedPackageFiles(env, code.packages, { app, draft: false }, scope, {
      graph: code.packageGraph,
      generation: published.generation,
    }),
  ]);
  // Imported by the name it is served under, as are the modules it
  // imports, by the import map.
  const entry = code.addresses[code.entry];
  return {
    scope,
    entry: modules.find(({ address }) => address === entry)?.served ?? "",
    runtime: code.runtime,
    css: pageCss(packages, scope, code.css),
    kit: code.kit,
    lazyKit: code.lazyKit,
    modules,
    packages,
    preload: code.preload,
    ...(code.packageGraph === undefined
      ? {}
      : { packageGraph: code.packageGraph }),
    preview: false,
  };
};

/**
 * The frame's document of App `document.app`'s published build, on its
 * published address, made from its release as it opens (`pages`, what
 * apps/versions/releases.ts `sealedPages` reads), nothing staged: its scope is
 * its artifact, each App module named where its release keeps it under
 * core's MAC (`releasedModuleName`), each package file likewise
 * (`namedPackageFiles`), every integrity the SHA-256 the release names.
 * The kit's files it loads are archived first (`archiveKitFiles`), put
 * back from the release's artifacts of them when gone. A release out of
 * force, or one whose pages can't be read as sealed, runs nothing: a
 * package graph revoked as harmful says so (`harmfulPackage`), anything
 * else is a 404.
 */
export const publishedFrameResponse = async (
  env: Env,
  document: FrameDocument,
  pages: () => Promise<PublishedPages>
): Promise<Response> => {
  const started = Date.now();
  if (document.draft) {
    // A draft's build is only ever a preview's, staged (`pageFrameResponse`).
    return refused(404);
  }
  let plan: FramePlan;
  try {
    plan = await publishedPlan(env, document, await pages());
  } catch (error) {
    if (!isExpectedError(error)) {
      throw error;
    }
    return error.code === "dependency.revoked"
      ? harmfulPackage()
      : refused(404);
  }
  return await frameResponse(document, plan, started);
};
