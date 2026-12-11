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
  pageEnterPath,
  pageEnteredPath,
  pageErrors,
  pageFrameMessage,
  pageFrameNotEntered,
  pageFrameForgotten,
  pageFramePing,
  pageFramePong,
  pictureMoment,
  pageFrameReady,
  pageKitPath,
  pageLanguageOf,
  pageModulePath,
  pageNestedDocuments,
  pageNestedInterfaces,
  pagePeerInterfaces,
} from "@grasp-os/shared/pages";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { sharedRun } from "@grasp-os/shared/shared-runs";
import type { SharedRun } from "@grasp-os/shared/shared-runs";
import { parse as parseImports } from "es-module-lexer/js";
import { z } from "zod";

import { heldMark, isHeld } from "./build-cache.ts";
import type { Swept } from "./cleanup.ts";
import { derivedHmacKey } from "./derived-keys.ts";
import { appPreview } from "./durable-objects.ts";
import { allInOrder } from "./in-order.ts";
import {
  packageFileKey,
  packageFilesVouchMs,
  recordedAs,
} from "./packages/files.ts";
import { bundlesRevoked } from "./release-in-force.ts";
import type { ServedFrom, Standing } from "./release-in-force.ts";
import { jsonOf } from "./request-body.ts";
import { artifactKey } from "./sealed-artifacts.ts";
import {
  inertAppPolicy,
  inertSvgPolicy,
  pageFramePolicy,
} from "./security-headers.ts";

// The document an App's page runs in, and the only code it can run.
//
// The frontend frames it from the App's own address (app-addresses.ts),
// an origin of its own apart from Grasp's, at `/_grasp/open?code=…`
// (app-hosts.ts), with a one-time code core handed it with the build
// (pages-rpc.ts, app-preview-rpc.ts): the only way to a document. It is
// served with a policy of its own (`pageFramePolicy`), because a `srcdoc`
// or `data:` frame inherits the policy of the page around it; only a
// document loaded over the network gets its own.
//
// That policy names every script the build may run, and nothing else:
// this document's own two inline scripts (the import map and the
// bootstrap below) by their hashes, the build's App modules by the
// directory core serves them from on the App's address,
// `/_app/<scope>/`, where core serves exactly the bytes it staged for that
// App, and the kit's by the directory core serves its files from,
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
// packages that need them (security-headers.ts): a worker started from a
// `blob:` address, and WebAssembly. So a change to the App's
// server can change what those run, not only the data the page shows: the
// build's hash doesn't pin the code they run. What it costs is that audit
// property, not the boundary. Neither reaches further than the page can
// (security-headers.ts says why), and App code nobody reviewed could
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
//   App's preview: each is its own scope, a hash of its App and its code
//   (`publishedFrame`, `previewFrame`), and a module is served only with
//   core's MAC over its App, scope, address and bytes (`stagedMac`), and
//   only on its own App's address, so nothing is ever served under a
//   directory but what was staged for it, nor on another App's address.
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
//   bytes are the same for every App and can name no MAC. So core stages,
//   in the build's scope, a mark naming each such file, under its MAC over
//   the App, scope, SHA-256, type, graph and generation, and serves one
//   only where its mark is (`packageAssetResponse`), exactly as the
//   build's modules are served only where staged. Each is served as what
//   its type says and nothing else (`packageFileTypes`: never a document),
//   never sniffed, under `inertAppPolicy` (an SVG under `inertSvgPolicy`,
//   which takes its inline styles alone): an SVG opened on its own runs
//   nothing and fetches nothing. The policy loads stylesheets, fonts, images and media from
//   the App's directory alone (security-headers.ts), so a package's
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
   * which is kept apart by that SHA-256 (packages/files.ts), or a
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
   * kit (pages.ts `kitOfClosure`): its update may import any of them,
   * which its import map, fixed once it loaded, must already name.
   */
  kit: Record<string, string>;
  /**
   * The code of each of `kit`'s files the App's modules load, by its name,
   * as this release has it: archived as the build is staged, so its frame
   * loads it after this release too (`archiveKitFiles`); a release seals
   * each as an artifact of its own, apart from its pages (app-releases.ts,
   * `SealedCode`). A preview's `kit` names more files than it loads; those
   * it doesn't are this release's.
   */
  kitCode: Record<string, string>;
  /**
   * Of `kit`'s files, those only an `import()` asks for, and a preview's
   * its pages don't load yet: never preloaded.
   */
  lazyKit: string[];
  css: string;
}

/** A build as a release seals it: its own code, its kit files apart. */
export type SealedCode = Omit<FrameCode, "kitCode">;

/**
 * The kit files a build loads, and where their bytes are read when one
 * isn't archived (`archiveKitFiles`): a build's own code, or a sealed
 * version's artifacts.
 */
interface KitSource {
  files: readonly string[];
  bytesOf: (file: string) => Promise<ArrayBuffer | Uint8Array>;
}

// Who may load a build's modules: a person whose frame core opened, on the
// App's own address, by the cookie its one-time code was turned into
// (app-hosts.ts), checked against their Grasp session on every request.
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
// App modules are kept and served by scope: a published build's own, of
// its App (`publishedFrame`), or one version of a draft opened read-only;
// and an App's preview's (`previewFrame`), shared by every builder's frame
// of it that takes its draft's writes, and every write. A module is kept
// under its scope with core's MAC over its App, the scope, its address
// and its bytes, checked on serve (`pageModuleResponse`), so another
// App's, another scope's address, or bytes moved from one, reads nothing.

/** How long a frame of a preview may still load a build it was handed once the preview let go of it (preview-results.ts). */
export const previewAccessMs = 60 * 60 * 1000;

/**
 * Where App `app`'s published build `artifact` is staged: the scope its
 * modules are kept in, which is also the artifact its frame is staged
 * under. The App's own: the build's artifact is a hash of its code alone,
 * the same for every App with the same code, and its address serves only
 * what was staged for it.
 */
export const publishedFrame = async (
  app: string,
  artifact: string
): Promise<string> =>
  await sha256Hex(canonicalJson(["published", app, artifact]));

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
// as core opened the build. In between, the build sits in R2
// (`stageFrame`), and the code core hands a frame says which build may be
// opened, not what bytes R2 hands back: anyone who can write the bucket
// without core's secret could otherwise swap a module or a manifest, and
// the frame would run it with the App's data. So:
//
// - A module is served only with core's MAC over its App, its scope, its
//   address and its bytes (`stagedMac`): it can't be changed, or moved to
//   another App, address or scope, without core's secret.
// - A manifest is served only with core's MAC over it and the build it
//   is for: it can't be written, edited, or moved to another build either.
// - Either one that doesn't pass is refused, logged and deleted, so the
//   next open stages the build again from the sealed bytes.
//
// On top of that, the import map names the sha384 of each module the
// frame loads first (`integrity`, Subresource Integrity), carried in the
// MAC'd manifest, so the browser checks the bytes it got too, whatever
// sits between core and it. Both, rather than SRI alone: a browser that
// doesn't read an import map's `integrity` ignores it, and SRI alone
// would let a tampered object sit in R2 until the build is staged again.
// The check on serve holds for every browser, so it is the one this
// relies on, and the only one for the modules a preview's frame loads
// later (`previewScripts`): the document names the integrity the manifest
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

/** A MAC of core's, as `stagedMac` writes it: an HMAC-SHA-256, base64url. */
const macPattern = /^[\w-]{43}$/u;

/** A release's artifact's generation (sealed-artifacts.ts). */
const generationPattern = /^[0-9a-f-]{1,64}$/u;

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
 * What core keeps of a build for its frame: its App modules by name, as
 * the addresses they are kept under in `scope`, and the kit's files it
 * loads (`FrameCode.kit`).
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
     * core and the browser check them against (`packageIntegrity`), the
     * generation of the release's artifact that holds it, for a published
     * build (none: core's copy of the builder's, packages/files.ts), and,
     * for a module alone, core's MAC naming it so for this App and scope
     * (`packageSubject`), which its address carries (`packageFileName`).
     */
    packages: z.record(
      z.string().regex(hashPattern),
      z
        .strictObject({
          sha256: z.string().regex(hashPattern),
          generation: z.string().regex(generationPattern).optional(),
          mac: z.string().regex(macPattern).optional(),
          /** What it is, where it is no module (`packageFileTypes`): served at its SHA-256 (`packageAssetResponse`), by its mark's MAC. */
          type: packageAssetTypeSchema.optional(),
        })
        .refine(({ mac, type }) => (mac === undefined) !== (type === undefined))
    ),
    /**
     * The files of `packages` its App modules import statically, by
     * address: the packages' entries its pages load as they start, which
     * its document asks for beside the App's own (`staticPackageFiles`).
     * Never one only an `import()` reaches, nor what those entries import.
     */
    preload: z.array(z.string().regex(hashPattern)),
    /** The approved graph its packages are of: what a revocation of it stops. */
    packageGraph: z.string().regex(hashPattern).optional(),
    /**
     * Where the manifest of its packages is kept, as its build read it
     * (pages.ts `WithManifest`): what a file of them found gone forgets,
     * so the builder puts them again (`dropManifestListing`). None for a
     * published build, whose files are its release's.
     */
    packagesManifest: z.string().optional(),
    /** A frame of the App's preview, whose policy takes its updates (`previewScripts`). */
    preview: z.boolean(),
  })
  .refine(
    ({ entry, kit, lazyKit, app, integrity, packages, preload }) =>
      Object.hasOwn(app, entry) &&
      Object.values(app).every((hash) => Object.hasOwn(integrity, hash)) &&
      lazyKit.every((file) => Object.values(kit).includes(file)) &&
      !sharesAnAddress(app, packages) &&
      preload.every((address) => packages[address]?.mac !== undefined)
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

/** Core's MAC under `purpose` over `subject` (canonical JSON), base64url. */
const stagedMac = async (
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
 * `stagedMac` spells it. The last of a MAC's 43 characters carries 2 bits
 * no byte holds, so 4 spellings decode to the same 32 bytes; only the one
 * `stagedMac` writes passes, so a file has one name, the one its import map
 * and integrity table name.
 */
const isStagedMac = async (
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

/** Whose a staged module is: an App's, at its draft's address or its published one. */
export interface ModuleOwner {
  app: string;
  draft: boolean;
}

/** How a module's or manifest's `customMetadata` names its address: `draft` or `published`. */
const addressMark = (draft: boolean): string => (draft ? "draft" : "published");

/**
 * What a staged module's MAC covers: whose, at which of its addresses (its
 * draft's, `draft`, or its published one), where it is kept, its bytes,
 * and the approved package graph of the build that staged it (`graph`,
 * none for a build of no packages): what a revocation of it stops as it
 * is served (`pageModuleResponse`), read from the module alone.
 */
const moduleSubject = async (
  { app, draft }: ModuleOwner,
  scope: string,
  hash: string,
  bytes: Uint8Array,
  graph: string | undefined
): Promise<Json> => [
  app,
  draft,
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

/** A package file's Subresource Integrity: the SHA-256 its manifest gives its bytes. */
const packageIntegrity = (sha256: string): string =>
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
export const frameKeepMs = 30 * day;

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
 * The format of a staged manifest (`frameManifestSchema`), in its key: a
 * manifest staged in another format is under another key, so no open
 * finds it, and the build is staged again in this one, rather than read
 * as a manifest it isn't. Raised with each change of the format, or of
 * where its modules are kept: `3` keeps modules by scope, `4` the kit's
 * by the set a build loads, `5` names the kit's files
 * (`kitFileResponse`), `6` keeps a published build per App
 * (`publishedFrame`) with each module's MAC over its App, `7` binds each
 * module and manifest to the App's published or draft address, `8` stages
 * the files of the App's packages beside its modules, by stream, each
 * checked by its SHA-256, `9` stages none of them, and names each by core's
 * MAC instead, served from where it is kept (`packageFileResponse`), `10`
 * names a page's stylesheets and the files they and its modules point at
 * among them, each staged as a mark in its scope (`packageAssetResponse`),
 * `11` names the packages' entries its App modules import statically, for
 * its document to ask for as it opens (`staticPackageFiles`).
 * What is left under an older key goes with the sweep (`sweepPageFrames`),
 * which reads the whole prefix: a manifest of an older format too, held
 * for a preview's scope (`heldMark`) or not, as nothing reads it again.
 */
const frameManifestFormat = 11;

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
 * What the MAC of a package file's mark covers (`packageAssetKey`): what
 * its name's does (`packageSubject`), and its type, which says what it is
 * served as.
 */
const packageAssetSubject = (
  owner: ModuleOwner,
  scope: string,
  named: {
    sha256: string;
    graph: string;
    generation: string | undefined;
    type: PackageAssetType;
  }
): Json => [packageSubject(owner, scope, named), named.type];

/** One module to stage: whose, where it is kept, and its bytes. */
interface StagedModule extends ModuleOwner {
  scope: string;
  hash: string;
  bytes: Uint8Array;
  /** The approved package graph of its build, if it has packages (`moduleSubject`). */
  graph: string | undefined;
}

/**
 * Puts `body`, a module of App `app`'s, at `key` with `mac`, core's MAC
 * over it, and the App and address it is for (which serving reads first), unless it is kept
 * there already: under that very MAC (one made with a key since rotated
 * is put anew, or it would be refused as corrupt on every serve), and,
 * `held`, marked so (`heldMark`), or else recently enough that the sweep
 * won't take it soon. Two stagings at once both write the same bytes.
 */
const keep = async (
  env: Env,
  key: string,
  body: Uint8Array | string,
  {
    mac,
    held,
    now,
    owner,
    graph,
  }: {
    mac: string;
    held: boolean;
    now: Date;
    owner: ModuleOwner;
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
      app: owner.app,
      address: addressMark(owner.draft),
      ...(graph === undefined ? {} : { graph }),
      ...(held ? { held: heldMark } : {}),
    },
  });
};

/**
 * Deletes the modules staged for App `app`'s preview, as its removal does
 * (app-preview.ts `discard`): every write's, in its preview's scope. The
 * object deletes the manifests it names (`deletePreviewBuilds`); a version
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
 * (app-preview.ts).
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
 * Keeps `modules` where frames load them, each with core's MAC (`keep`),
 * `held` or not: every write settled before it answers or throws, so none
 * lands after the staging ended (app-preview.ts deletes what one left).
 */
export const stageModules = async (
  env: Env,
  modules: readonly StagedModule[],
  { now = new Date(), held = false }: { now?: Date; held?: boolean } = {}
): Promise<void> => {
  if (modules.some(({ bytes }) => bytes.byteLength > frameObjectMaxBytes)) {
    throw oversizedBuild();
  }
  await allInOrder(
    modules.map(async ({ app, draft, scope, hash, bytes, graph }) => {
      const owner = { app, draft };
      const mac = await stagedMac(
        env,
        modulePurpose,
        await moduleSubject(owner, scope, hash, bytes, graph)
      );
      await keep(env, moduleKey(scope, hash), bytes, {
        mac,
        held,
        now,
        owner,
        graph,
      });
    })
  );
};

/** `owner`'s modules of `code`, kept under `scope` at their addresses. */
export const appModules = (
  {
    modules,
    addresses,
    packageGraph,
  }: Pick<FrameCode, "modules" | "addresses" | "packageGraph">,
  owner: ModuleOwner,
  scope: string
): StagedModule[] =>
  Object.entries(modules).map(([name, code]) => ({
    ...owner,
    scope,
    hash: addresses[name] ?? "",
    bytes: encoder.encode(code),
    graph: packageGraph,
  }));

/**
 * Where a published build's package file is kept: the generation of its
 * release's artifact of it (app-releases.ts `sealedPages`), which no sweep
 * of the builder's files takes. A draft's build's are core's copy of the
 * builder's (packages/files.ts).
 */
type PackageGeneration = (sha256: string) => Promise<string>;

/** The files of the App's packages a build loads, as its manifest names them (`namedPackageFiles`). */
export type NamedPackageFiles = FrameManifest["packages"];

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
  }: { graph: string | undefined; generation: PackageGeneration | undefined }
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
                mac: await stagedMac(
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
 * (preview-build.ts `refreshOf`). Its modules alone: the rest are served
 * at their SHA-256 (`packageAssetResponse`), never imported by address.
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
 * frame takes puts it in place (`pageFrameResponse`, preview-build.ts
 * `refreshOf`), so a stylesheet a build no longer has goes with the CSS
 * that imported it. The page's own comes last, so it wins a tie. Imported
 * as a page loads any stylesheet: the frame refuses any `<link>` with an
 * address (`bootstrap`).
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
        const mac = await stagedMac(env, kitFilePurpose, file);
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
 * Run at every staging of a build (`stageFrame`, `stageSealedFrame`), so
 * an archived file gone or refused (`archivedKitFile`) is put again from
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
    (await isStagedMac(env, kitFilePurpose, file, kept.customMetadata?.mac)) &&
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
 * This release's kit files whose compressed twin (`kitFileBrotli`) this
 * isolate checked, by name: true when it decompresses to the bytes the
 * name is the hash of, and is served from then on; false when it doesn't
 * or the release has none, logged once, and never asked for again.
 */
const kitTwinChecked = new Map<string, boolean>();

/**
 * Whether `compressed` decompresses, no further than any file core
 * serves, to the bytes kit file name `file` is the hash of.
 */
const isTwinOf = async (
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
 * The twin of kit file `file` (`kitFileBrotli`), only for one of this
 * release's, null when the release has none; undefined for one not this
 * release's, and when the static assets failed to answer (the listing or
 * the twin), which the next request asks again. It never throws: a twin
 * only saves bytes, and never stops the plain file being served.
 */
const releaseKitTwin = async (
  assets: Fetcher,
  file: string
): Promise<ArrayBuffer | null | undefined> => {
  try {
    // Only this release's files have a twin. Asked first, it also keeps
    // `kitTwinChecked` to this release's few files: any name of 64 hex
    // digits would otherwise add an entry for the isolate's life.
    const release = await releaseKitFiles(assets);
    return release.has(file) ? await kitFileBrotli(assets, file) : undefined;
  } catch {
    return undefined;
  }
};

/**
 * This release's kit file `file` as the release compressed it with
 * Brotli (`releaseKitTwin`): undefined when there is none to serve, for a
 * twin that isn't its bytes compressed or is missing (`kitTwinChecked`).
 * Checked as `releaseKitFile` checks the file: the static assets serve it
 * as their platform decides, and a twin decoded or altered on the way
 * would be cached for a year as code no browser can read.
 */
const releaseKitFileBrotli = async (
  assets: Fetcher,
  file: string
): Promise<ArrayBuffer | undefined> => {
  if (kitTwinChecked.get(file) === false) {
    return undefined;
  }
  const compressed = await releaseKitTwin(assets, file);
  if (compressed === undefined) {
    return undefined;
  }
  // Concurrent first requests for a file each check it, and log a bad
  // one: a decompression and a hash of about 2 ms at most, less than a
  // request sharing another's work waits (shared-runs.ts polls from 5 ms).
  const checked = kitTwinChecked.get(file);
  if (checked === undefined) {
    const twin = compressed !== null && (await isTwinOf(compressed, file));
    kitTwinChecked.set(file, twin);
    if (!twin) {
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
  // kit file only to its own frame (app-hosts.ts `isOwn`), so no shared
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
 * dispatch namespace answers its static files `max-age=0` (frontend.ts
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

/** A kit file's Subresource Integrity: the SHA-256 its name is. */
const kitFileIntegrity = (file: string): string =>
  `sha256-${toBase64(fromHex(file) ?? new Uint8Array())}`;

/**
 * Whether a manifest's package files are core's copies of the builder's
 * (packages/files.ts), which the sweep takes `packageFilesKeepMs` after
 * they were last put, as its customMetadata marks it (`frameStaged`).
 */
const builderFilesMark = "builder";

/** How a build is staged (`stageFrame`). */
interface StageOptions {
  /** Whose build it is. */
  app: string;
  /** A build of the App's preview, which its policy alone says. */
  preview?: boolean;
  /** Where its App modules are kept: its artifact's own scope, or its preview's (`previewFrame`). */
  scope?: string;
  /** Where the manifest of its packages is kept, as its build read it (`frameManifestSchema`). */
  packagesManifest?: string | null;
  /** A published build's: where its release keeps each of its package files. */
  packageGeneration?: PackageGeneration;
  /** Its package files as named already for its frames (`previewPackageFiles`): named here otherwise. */
  named?: NamedPackageFiles;
}

/**
 * Stages a mark of each of `packages`, a build's package files, that is
 * no module (`namedPackageFiles`), where its frame in `scope` asks for it
 * (`packageAssetKey`), with core's MAC over what it serves
 * (`packageAssetSubject`), and the generation of the release's artifact
 * it is served from, if any, as its bytes (`packageAssetResponse`), as
 * `keep` keeps a module: `held` in a preview's scope, where it goes with
 * the App (`deletePreviewModules`), or else with the sweep. Every write
 * settled before it answers or throws.
 */
const stagePackageAssets = async (
  env: Env,
  packages: NamedPackageFiles,
  {
    owner,
    scope,
    graph,
    held,
    now,
  }: {
    owner: ModuleOwner;
    scope: string;
    graph: string | undefined;
    held: boolean;
    now: Date;
  }
): Promise<void> => {
  const assets = new Map(
    Object.values(packages).flatMap(({ sha256, generation, type }) =>
      type === undefined
        ? []
        : [[packageAssetOf(sha256, type), { sha256, generation, type }]]
    )
  );
  await allInOrder(
    [...assets.values()].map(async ({ sha256, generation, type }) => {
      const mac = await stagedMac(
        env,
        packageAssetPurpose,
        packageAssetSubject(owner, scope, {
          sha256,
          graph: graph ?? "",
          generation,
          type,
        })
      );
      await keep(env, packageAssetKey(scope, sha256, type), generation ?? "", {
        mac,
        held,
        now,
        owner,
        graph,
      });
    })
  );
};

/**
 * The addresses of `packages`' modules that `modules`, a build's App
 * modules, import statically (`import … from "./<address>.js"`, and
 * `export … from`), in the order they are first named: the entries of its packages its pages
 * load as they start. One only an `import()` names stays lazy, as do the
 * files an entry imports in turn, which only it names. Read with the
 * lexer the App's modules were addressed with (@grasp-os/shared's
 * module-addresses.ts).
 */
const staticPackageFiles = (
  modules: Readonly<Record<string, string>>,
  packages: FrameManifest["packages"]
): string[] => {
  const found = new Set<string>();
  for (const code of Object.values(modules)) {
    const [imports] = parseImports(code);
    for (const { specifier, type } of imports) {
      const address = /^\.\/(?<address>[0-9a-f]{64})\.js$/u.exec(
        specifier ?? ""
      )?.groups?.address;
      if (
        (type === "static" || type === "reexport-star") &&
        address !== undefined &&
        packages[address]?.mac !== undefined
      ) {
        found.add(address);
      }
    }
  }
  return [...found];
};

/**
 * Stages all of a build's App modules and its manifest (`stageFrame`), the
 * manifest last; each marked held in an App's preview's scope (`heldMark`).
 * Its package files are named, never copied (`namedPackageFiles`).
 */
const stageAll = async (
  env: Env,
  artifact: string,
  code: SealedCode,
  {
    app: owner,
    preview = false,
    scope = artifact,
    now,
    vouch,
    packagesManifest = null,
    packageGeneration,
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
  // A preview's build is the draft's, served on its address alone.
  const app = appModules(code, { app: owner, draft: preview }, scope);
  const [, packages] = await allInOrder([
    stageModules(env, app, { now, held }),
    named ??
      namedPackageFiles(
        env,
        code.packages,
        { app: owner, draft: preview },
        scope,
        {
          graph: code.packageGraph,
          generation: packageGeneration,
        }
      ),
  ]);
  await stagePackageAssets(env, packages, {
    owner: { app: owner, draft: preview },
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
        app.map(
          async ({ bytes, hash }) =>
            [hash, await moduleIntegrity(bytes)] as const
        )
      )
    ),
    packages,
    preload: staticPackageFiles(code.modules, packages),
    ...(code.packageGraph === undefined
      ? {}
      : { packageGraph: code.packageGraph }),
    ...(packagesManifest === null ? {} : { packagesManifest }),
    preview,
  };
  // Of the builder's files, which the sweep takes (`frameStaged`).
  const builderFiles =
    packageGeneration === undefined && Object.keys(packages).length > 0;
  const text = JSON.stringify(manifest);
  if (encoder.encode(text).byteLength > frameObjectMaxBytes) {
    throw oversizedBuild();
  }
  await env.FILES.put(frameKey(artifact), text, {
    customMetadata: {
      mac: await stagedMac(env, manifestPurpose, [artifact, text]),
      // That it was staged in full under core's key now, read by the next
      // staging alone: what is served is checked by `mac`.
      staged: vouch,
      // Whose it is, so a module missing from under it drops it only on
      // its own App's address (`pageModuleResponse`).
      app: owner,
      address: addressMark(preview),
      ...(held ? { held: heldMark } : {}),
      ...(builderFiles ? { packageFiles: builderFilesMark } : {}),
    },
  });
};

/** Whether `kept`, a build's manifest as R2 holds it, says it is staged as `frameStaged` says, `vouch` its mark. */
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
export const frameStaged = async (
  env: Env,
  artifact: string,
  { held = false, now = new Date() }: { held?: boolean; now?: Date } = {}
): Promise<boolean> =>
  isStaged(
    await env.FILES.head(frameKey(artifact)),
    await stagedMac(env, stagedPurpose, artifact),
    { held, now }
  );

/** The stagings running now in this isolate, by artifact (`stageFrame`). */
const stagingsRunning = new Map<string, SharedRun<boolean>>();

/** How long one staging may take before another starts in its place. */
const stagingMs = 60 * 1000;

/**
 * `stageFrame`, of the build `load` reads (its code, and its kit files'
 * source), read only once this isolate isn't staging it already.
 */
const stageBuild = async (
  env: Env,
  artifact: string,
  load: () => Promise<{ code: SealedCode; kit: KitSource }>,
  options: StageOptions & { now?: Date }
): Promise<boolean> =>
  await sharedRun(stagingsRunning, artifact, stagingMs, async () => {
    const now = options.now ?? new Date();
    const held = (options.scope ?? artifact) !== artifact;
    const { code, kit } = await load();
    const [staged] = await allInOrder([
      frameStaged(env, artifact, { held, now }),
      archiveKitFiles(env, kit),
    ]);
    if (staged) {
      if (held && code.packageGraph !== undefined) {
        // A preview's scope, which its builds share, holds one mark of a
        // file two of them name, under the graph of the one staged last:
        // put again under this build's, so going back to a build staged
        // before serves its files as its own graph says, never as one
        // revoked since says.
        const owner = { app: options.app, draft: options.preview ?? false };
        const scope = options.scope ?? artifact;
        await stagePackageAssets(
          env,
          options.named ??
            (await namedPackageFiles(env, code.packages, owner, scope, {
              graph: code.packageGraph,
              generation: options.packageGeneration,
            })),
          { owner, scope, graph: code.packageGraph, held, now }
        );
      }
      return false;
    }
    const vouch = await stagedMac(env, stagedPurpose, artifact);
    await stageAll(env, artifact, code, { ...options, now, vouch });
    return true;
  });

/**
 * Keeps a build where its frame loads it, once (whether it staged it now):
 * a build whose manifest is kept, recently (`frameVouchMs`), as staged in
 * full under core's key now, is staged already, and nothing else of it is
 * read or hashed but its kit files (below). Otherwise its App modules
 * under `scope` (its artifact, or its preview's, `previewFrame`) at their
 * addresses (`stageModules`), each only when not kept so already
 * (`keep`), each MAC'd as App `app`'s, and the build's manifest
 * under its artifact, with core's MAC (checked on serve, as above). The
 * modules go first, so a manifest is never there without them; the sweep
 * may still take one (it can't delete only if unchanged), and a module or
 * manifest not as core staged it is deleted as it is served, the
 * manifest with a module of its own scope (`dropCorrupt`), so the next
 * open stages the build again. One staged under a key since rotated is staged
 * again in full. Opens of one build at once in this isolate share one
 * staging (`sharedRun`); in two isolates both write the same bytes. A
 * chat's preview's build is staged as one (`preview`), which only its
 * policy says. The kit's files it names are archived at every open
 * (`archiveKitFiles`), staged already or not, before its manifest is
 * staged: one gone since is put again, or the open fails. Its package
 * files are named in its manifest, never copied (`namedPackageFiles`),
 * with where the manifest of them is kept (`packagesManifest`, as its
 * build read it), for one of them found gone to forget.
 */
export const stageFrame = async (
  env: Env,
  artifact: string,
  code: FrameCode,
  options: Omit<StageOptions, "packageGeneration"> & { now?: Date }
): Promise<boolean> => {
  // Only the files the build loads (its lazy ones among them), which its
  // artifact names: nothing else `kitCode` might hold. A preview's map
  // names the kit's other files too, which it never loaded: those are
  // never archived (see the threat model above).
  const loaded = new Set(Object.values(code.kit));
  const kit: KitSource = {
    files: Object.keys(code.kitCode).filter((file) => loaded.has(file)),
    bytesOf: async (file) =>
      await Promise.resolve(encoder.encode(code.kitCode[file] ?? "")),
  };
  return await stageBuild(
    env,
    artifact,
    async () => await Promise.resolve({ code, kit }),
    options
  );
};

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
      // Inert, whoever sends a frame to it (security-headers.ts).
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
const builtOn = (graph: string | undefined): string[] =>
  graph === undefined ? [] : [graph];

/**
 * What was found gone, or not as core staged it, under a manifest: one of
 * its App modules, by its address, or one of its package files, by its
 * SHA-256 and, for one that is no module, its type (none for a module):
 * only a manifest naming a file of that SHA-256 as that type lists it;
 * and, for a published build's, the generation of the release's artifact
 * the manifest names it at, which only a manifest naming that one lists.
 */
export type GoneFile =
  | { module: string }
  | { packageFile: string; type?: PackageAssetType; generation?: string };

/** A package file of SHA-256 `sha256` and `type` found gone (`GoneFile`): a module's names no type. */
const goneFileOf = (sha256: string, type: PackageFileType): GoneFile =>
  type === "js" ? { packageFile: sha256 } : { packageFile: sha256, type };

/**
 * Deletes the manifest at `key` when it lists `gone` and is `owner`'s, so
 * the next open of its build stages it again: one it doesn't list, or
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
  owner?: ModuleOwner
): Promise<void> => {
  const manifest = await env.FILES.get(key);
  if (manifest === null) {
    return;
  }
  if (
    manifest.size > frameObjectMaxBytes ||
    (owner !== undefined &&
      (manifest.customMetadata?.app !== owner.app ||
        manifest.customMetadata.address !== addressMark(owner.draft)))
  ) {
    await manifest.body.cancel();
    return;
  }
  const listed = z
    .object({
      app: z.record(z.string(), z.string()),
      packages: z.record(
        z.string(),
        z.object({
          sha256: z.string(),
          generation: z.string().optional(),
          type: z.string().optional(),
        })
      ),
      packagesManifest: z.string().optional(),
    })
    .safeParse(jsonOf(await manifest.text()));
  if (
    !listed.success ||
    !("module" in gone
      ? Object.values(listed.data.app).includes(gone.module)
      : Object.values(listed.data.packages).some(
          ({ sha256, generation, type }) =>
            sha256 === gone.packageFile &&
            type === gone.type &&
            (gone.generation === undefined || generation === gone.generation)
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
 * Lets go of the manifest that stands for `owner`'s file `gone` in
 * `scope`, which is gone or not as core staged it, so the next open
 * stages that build again rather than take the manifest for its files
 * (`stageFrame`). Where each kind of frame keeps its manifest: a
 * published build, and a draft's version opened read-only, under their
 * scope, which is their artifact (`dropManifestListing`), only a manifest
 * that lists the file, and only `owner`'s own; the preview of the draft
 * as it is now, which shares one scope among its builds, under the build
 * its object keeps, which the object lets go of when it lists the file
 * (app-preview.ts `dropKeptFrame`), so its next open builds it again, the
 * draft unchanged.
 */
const dropManifestOf = async (
  env: Env,
  owner: ModuleOwner,
  scope: string,
  gone: GoneFile
): Promise<void> => {
  const preview = await previewFrame(owner.app, "", { updates: true });
  if (owner.draft && scope === preview.scope) {
    await appPreview(env, appIdSchema.parse(owner.app)).dropKeptFrame(gone);
    return;
  }
  await dropManifestListing(env, frameKey(scope), gone, owner);
};

/** Deletes `owner`'s module at `key`, in `scope`, not as core staged it, and the manifest standing for it (`dropManifestOf`). */
const dropCorrupt = async (
  env: Env,
  owner: ModuleOwner,
  { scope, hash, key }: { scope: string; hash: string; key: string }
): Promise<void> => {
  await env.FILES.delete(key);
  await dropManifestOf(env, owner, scope, { module: hash });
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
 * Who asks for a module of the App's address (app-hosts.ts). `ask` is
 * asked before anything is read from storage for the asker: `refused`
 * when they may not load the App's modules there, `limited` when they ask
 * more than they may (`AppHost.admitRequest`), else where `from` stands,
 * `served` for none, read with who asks in one read. `mayDrop` says
 * whether one more file found gone or not as core staged it may let go
 * of the manifest standing for it now: counted, so asking for files that
 * aren't there over and over reads and drops nothing past what the person
 * may ask.
 */
export interface ModuleGate {
  readonly ask: (
    from?: ServedFrom
  ) => Promise<Standing | "refused" | "limited">;
  readonly mayDrop: () => Promise<boolean>;
}

/** What answers an asker `ModuleGate` refused or limited. */
const askerRefusal = (asked: "refused" | "limited"): Response =>
  refused(asked === "limited" ? 429 : 403);

/**
 * `answer`, once `gate` lets its asker in; else what refuses them
 * (`askerRefusal`), nothing read for them.
 */
const forAsker = async (
  gate: ModuleGate,
  answer: () => Promise<Response>
): Promise<Response> => {
  const asked = await gate.ask();
  return asked === "refused" || asked === "limited"
    ? askerRefusal(asked)
    : await answer();
};

/** Runs `drop`, letting go of what stands for a file gone, when `gate` lets one more go now (`mayDrop`). */
const dropAdmitted = async (
  gate: ModuleGate,
  drop: () => Promise<void>
): Promise<void> => {
  if (await gate.mayDrop()) {
    await drop();
  }
};

/**
 * What a frame's ask for `owner`'s package file is answered while it is
 * out of force (`packageFileResponse`), or while its asker may not have
 * it (`gate`), or undefined while it is served.
 */
const packageFileOutOfForce = async (
  env: Env,
  owner: ModuleOwner,
  scope: string,
  gate: ModuleGate,
  {
    sha256,
    graph,
    generation,
    type,
  }: {
    sha256: string;
    graph: string;
    generation: string | undefined;
    type: PackageFileType;
  }
): Promise<Response | undefined> => {
  const standing = await gate.ask(
    generation === undefined
      ? { graph }
      : { graph, released: { sha256, generation } }
  );
  if (standing === "refused" || standing === "limited") {
    return askerRefusal(standing);
  }
  if (standing === "revoked") {
    return harmfulPackage();
  }
  if (standing === "moved" && generation !== undefined) {
    await dropAdmitted(gate, async () => {
      await dropManifestOf(env, owner, scope, {
        ...goneFileOf(sha256, type),
        generation,
      });
    });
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
 * `owner`'s package file of SHA-256 `sha256` and graph `graph`, a
 * frame's in `scope`, as `type` (`packageFileHeaders`): only while it is
 * in force (`packageFileOutOfForce`), then streamed from where it is
 * kept, by `generation` the release's artifact holding it, else core's
 * copy of the builder's, never copied, when storage recorded it as that
 * SHA-256. A draft's file gone or not its bytes is a 404, logged, its
 * frame's manifest dropped (`dropManifestOf`), so the frame fails to start
 * as any does and its "Try again" builds the draft afresh, the builder
 * putting the file again. A release's artifact is never deleted here.
 */
const servedPackageFile = async (
  env: Env,
  owner: ModuleOwner,
  scope: string,
  gate: ModuleGate,
  {
    sha256,
    graph,
    generation,
    type,
  }: {
    sha256: string;
    graph: string;
    generation: string | undefined;
    type: PackageFileType;
  }
): Promise<Response> => {
  const out = await packageFileOutOfForce(env, owner, scope, gate, {
    sha256,
    graph,
    generation,
    type,
  });
  if (out !== undefined) {
    return out;
  }
  const kept = await env.FILES.get(
    generation === undefined
      ? packageFileKey(sha256)
      : artifactKey(sha256, generation)
  );
  if (
    kept !== null &&
    kept.size <= frameObjectMaxBytes &&
    recordedAs(kept, sha256)
  ) {
    return new Response(kept.body, { headers: packageFileHeaders(type) });
  }
  await kept?.body.cancel();
  if (generation !== undefined) {
    log.error("release.artifact_corrupt", { sha256, generation });
    return refused(404);
  }
  if (kept === null) {
    log.error("packages.file_missing", { sha256 });
  } else {
    log.error("packages.file_corrupt", { sha256, bytes: kept.size });
    await env.FILES.delete(packageFileKey(sha256));
  }
  await dropAdmitted(gate, async () => {
    await dropManifestOf(env, owner, scope, goneFileOf(sha256, type));
  });
  return refused(404);
};

/**
 * The file of the App's packages at `url` (`packageFilePath`), as its
 * frame's import map points the file's address at it, or null when the
 * path isn't one's. Served only when core's MAC in its name is the one
 * core made for `owner`'s frame of that scope, SHA-256, graph and
 * generation (`packageSubject`), else a 404, nothing dropped; and only
 * while it is in force: never once its graph is revoked
 * (`harmfulPackage`), and a published build's only while a release of the
 * App in force holds it at that generation (release-in-force.ts
 * `servedStandingRead`; held at another now, the manifest naming the
 * old one goes, `dropManifestOf`). Then streamed from where it is kept
 * (`servedPackageFile`), which the browser checks again
 * (`packageIntegrity`). Who asks is read with where the file stands, in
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
    !(await isStagedMac(
      env,
      packagePurpose,
      packageSubject(owner, scope, { sha256, graph, generation }),
      mac
    ))
  ) {
    return await forAsker(
      gate,
      async () => await Promise.resolve(refused(404))
    );
  }
  return await servedPackageFile(env, owner, scope, gate, {
    sha256,
    graph,
    generation,
    type: "js",
  });
};

/** The most bytes a package file's mark holds: a generation (`stagePackageAssets`). */
const packageAssetMarkMaxBytes = 64;

/**
 * The file of the App's packages at `url` that is no module
 * (`packageAssetPath`), as a stylesheet or module of its build points at
 * it, or null when the path isn't one's. Served only where its build
 * staged a mark of it for `owner`'s frame of that scope, on its own
 * address, under core's MAC (`stagePackageAssets`), else a 404: a mark
 * missing, as the sweep takes one, or not as core staged it, which is
 * deleted, drops the manifest that names the file (`dropManifestOf`), so
 * the next open stages the build again. Then served as the package's
 * module would be (`servedPackageFile`), as its type, inert. For an asker
 * `gate` let in already (`pageModuleResponse`).
 */
const packageAssetResponse = async (
  env: Env,
  owner: ModuleOwner,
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
  const mark = await env.FILES.get(key);
  if (mark === null) {
    await dropAdmitted(gate, async () => {
      await dropManifestOf(env, owner, scope, { packageFile: sha256, type });
    });
    return refused(404);
  }
  if (
    mark.customMetadata?.app !== owner.app ||
    mark.customMetadata.address !== addressMark(owner.draft)
  ) {
    // Another App's, its other address's, or none's: left as it is.
    await mark.body.cancel();
    return refused(404);
  }
  const { graph = "", mac = "" } = mark.customMetadata;
  if (mark.size > packageAssetMarkMaxBytes) {
    // Larger than core stages: not read.
    await mark.body.cancel();
  }
  const generation =
    mark.size > packageAssetMarkMaxBytes
      ? null
      : (await mark.text()) || undefined;
  if (
    generation === null ||
    owner.draft !== (generation === undefined) ||
    !(await isStagedMac(
      env,
      packageAssetPurpose,
      packageAssetSubject(owner, scope, { sha256, graph, generation, type }),
      mac
    ))
  ) {
    // Not what core staged here: never served. Gone, and the build's
    // manifest with it, so the next open stages the build again.
    log.error("page_frame.package_asset_corrupt", { sha256 });
    await env.FILES.delete(key);
    await dropAdmitted(gate, async () => {
      await dropManifestOf(env, owner, scope, { packageFile: sha256, type });
    });
    return refused(404);
  }
  return await servedPackageFile(env, owner, scope, gate, {
    sha256,
    graph,
    generation,
    type,
  });
};

/**
 * App `app`'s own module at `url`, as `pageModuleResponse` answers it, for
 * an asker `gate` let in already.
 */
const appModuleResponse = async (
  env: Env,
  owner: ModuleOwner,
  url: URL,
  gate: ModuleGate
): Promise<Response> => {
  const { app } = owner;
  const address = addressMark(owner.draft);
  const { scope, visit, hash } = modulePath.exec(url.pathname)?.groups ?? {};
  if (scope === undefined || hash === undefined) {
    // Under the modules' path but no module's address: nothing, rather
    // than anything else core answers.
    return refused(404);
  }
  // Every address a module is served at is one the frame's import map
  // names, or one of the draft's own modules, whose bytes are checked
  // here: with a query, even an empty one, it is another to the browser,
  // which then checks nothing; a visit is a preview's alone.
  if (url.href.includes("?") || (visit !== undefined && !owner.draft)) {
    return refused(404);
  }
  const key = moduleKey(scope, hash);
  const module = await env.FILES.get(key);
  if (module === null) {
    // Swept from under a manifest that still stands for it (the sweep
    // can't delete only what is old): the build's manifest goes too, so
    // the next open stages the build again.
    await dropAdmitted(gate, async () => {
      await dropManifestOf(env, owner, scope, { module: hash });
    });
    return refused(404);
  }
  if (
    module.customMetadata?.app !== app ||
    module.customMetadata.address !== address
  ) {
    // Another App's, its other address's, or none's: not read, and left
    // as it is.
    await module.body.cancel();
    return refused(404);
  }
  if (module.size > frameObjectMaxBytes) {
    // Larger than core stages: not read.
    await module.body.cancel();
    log.error("page_frame.module_corrupt", { hash, bytes: module.size });
    await dropAdmitted(gate, async () => {
      await dropCorrupt(env, owner, { scope, hash, key });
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
      ? askerRefusal(standing)
      : harmfulPackage();
  }
  const bytes = new Uint8Array(await module.arrayBuffer());
  if (
    !(await isStagedMac(
      env,
      modulePurpose,
      await moduleSubject(owner, scope, hash, bytes, graph),
      module.customMetadata.mac
    ))
  ) {
    // Not what core staged here: never served. Gone, and the build's
    // manifest with it, so the next open stages the build again.
    log.error("page_frame.module_corrupt", { hash });
    await dropAdmitted(gate, async () => {
      await dropCorrupt(env, owner, { scope, hash, key });
    });
    return refused(404);
  }
  return new Response(bytes, { headers: moduleHeaders });
};

/**
 * App `app`'s module at `url`, as its frame imports it on the App's own
 * address (app-hosts.ts), its draft's (`draft`) or its published one, or
 * null when the path isn't one: only bytes core's MAC says it kept there
 * for that App at that address. One staged for another App, or for the
 * App's other address (a draft's on the published one), is a 404 and
 * stays as it is, so no App's frame can delete another's;
 * one of the App's own that isn't as core staged it is deleted
 * (`dropCorrupt`), and so is the manifest of one that is missing. One of
 * a build whose package graph (in its MAC, `moduleSubject`) was revoked
 * since is refused, in the words a person reads (`harmfulPackage`).
 *
 * Who asks is decided by `gate` before anything is read from storage for
 * them, whatever the address: one it refuses gets a 403 (one that asks
 * more than it may a 429), and nothing is read, deleted, dropped or
 * served. A package file's address names its graph, so who asks is read
 * with where it stands, in one read; any other file's is read once the
 * asker is in. A file gone drops what stands for it only as often as
 * `gate` lets it (`mayDrop`).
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
  return (
    (await packageFileResponse(env, owner, url, gate)) ??
    (await forAsker(
      gate,
      async () =>
        (await packageAssetResponse(env, owner, url, gate)) ??
        (await appModuleResponse(env, owner, url, gate))
    ))
  );
};

// The bootstrap also tells the page each time the person acts in this
// frame, on the one port the page's bridge runs over: the page counts a
// page's navigation, a save or a link as the person's only on such an
// act (frame-acts.ts), never on activation the frame may have focused
// itself into. The page's code shares this realm, so what reports runs
// before any of it, and keeps what it needs where that code never
// reaches:
// - the port the page handed, and the intrinsics it reports, relays and
//   listens with, are taken as this script starts, before any module
//   loads, and held in its closure only, never on a global or a
//   prototype; patching `MessagePort.prototype` or
//   `EventTarget.prototype` later changes nothing here;
// - the page's code gets a port of a channel of this script's own
//   (`relayed`), never the page's: this script passes on each text, and
//   the end of the session (`null`), both ways, and nothing else; out at
//   once, by that port's own `postMessage`, so no hop through the channel
//   puts a message behind an act made after it. So an act is the one
//   message on the page's port that isn't text (`true`), which only this
//   script posts, and an act reaches the page before anything the page's
//   code sent after it: one port delivers in the order its messages were
//   posted;
// - its listeners are the window's first, in the capture phase, so no
//   listener of the page's runs before them or stops them;
// - it reads only an event the browser made (`isTrusted`, each event's
//   own property that no script can redefine, read before anything
//   else of the event), never one a script dispatched.
//
// The rule, with no state about presses: an act is a trusted `click` of
// the primary button, which a mouse, a tap, Enter or Space on a control
// and assistive technology all make; nothing else is. At most one a
// task: a label's click and the click it passes on to its control are
// one, the second dropped until the next press, a key's release (a held
// Space clicks in its `keyup`'s task) or a message of this script's own
// channel says the task is over (a task, not a microtask, which runs
// between the two). None for a key's repeat: a held Enter clicks in the
// task of each repeating `keydown`, which takes that task's click as a
// click does. Every trusted `pointerdown` and `keydown`, of any button or
// key, posts `false`, which drops an act not yet spent: an old act never
// outlives new input, and a click's own press goes before it.
// What the frame sends once its own activation has ended (which this
// script reads with the getter taken at start, in the frame's own order)
// goes after `false` too: a save or a link asked long after its click
// pays with none. So a save or a link is asked in a click's handler; one
// asked on a press alone gets no act (a link asks the person first). The
// report carries nothing: what counts is that it came over this port as
// no text, which only this script posts. The page's own port and the
// page's window are its own to post on, and the page reads no act from
// them.
//
// It also keeps the page from making a document of its own, before any
// of the page's code runs. A nested document, even an empty
// `about:blank` one, which `frame-src 'none'` doesn't stop, is a realm
// with its own WebRTC (a peer connection to a TURN server is a way out no
// policy closes, security-headers.ts) and its own network. The frame's
// policy makes every sink of the HTML parser (`innerHTML`,
// `insertAdjacentHTML`, `DOMParser`, `document.write`, `srcdoc`, …) take
// a string only through the one Trusted Types policy it allows,
// `default`, which this script makes, and this script closes what is
// left, so a page can't create a nested realm:
// - It checks that the browser enforces Trusted Types first, by giving a
//   detached element's `innerHTML` a string before any policy exists: a
//   browser that takes it would parse a page's markup, nested documents
//   and all, so the page isn't started there, and the page says the
//   browser is too old.
// - Then it makes the `default` policy, before any of the page's code
//   runs. The frame's policy names no other, and a second `default` is
//   refused, so the page can neither make a policy of its own nor replace
//   this one; it can only call it (`trustedTypes.defaultPolicy`), which
//   checks the same. The browser hands it each string as a sink takes it,
//   already converted, and parses exactly what it returns: the same
//   string, or nothing (a refusal, a `TypeError`). It never rewrites one,
//   so the browser parses the very string it checked. A sanitiser that
//   parses, cleans and writes markup out again hands the browser a second
//   string, parsed in another context, the way mutation XSS gets past
//   one; and one that runs in this realm runs on DOM methods the page's
//   code can redefine first (DOMPurify, once a page redefines
//   `Element.prototype.innerHTML`'s getter, returns markup of the page's
//   choosing).
// - It lets markup through unless a tag in it is named in
//   `markupRefused`: every element that holds a document of its own,
//   `frameset` (which holds frames), `link` (an address the parser sets,
//   past the locks on `href` below), `meta` (a refresh navigates) and
//   `base`; or it declares an XML entity. The HTML and XML parsers make
//   an element only from a tag, `<`, perhaps `/`, then a name up to
//   whitespace, `/` or `>`, lowercased in ASCII alone, with no reference
//   ever decoded in it; the tree builder renames only `image` and SVG's
//   and MathML's own cases, none of them to a refused name. So every such
//   name is read here as the parsers read it, and refused, each part of
//   a prefixed XML name (`x:iframe`) on its own. A control character ends
//   a name here too: WebKit's XML parser ends one at any but NUL
//   (`<embed\x01/>` is an embed there), and no engine joins a name
//   across one (every character, in each engine's HTML and XML parsers,
//   measured December 2026). XML builds markup out of references only
//   through an entity declared in the document (`<!ENTITY`; a browser
//   fetches no outside one), so a string declaring one is refused. A
//   string that merely mentions such a tag (in a comment, an attribute)
//   is refused as well; charts, styles and SVG name none.
// - Script addresses pass only from `blob:`: what a worker starts from,
//   under the App's own origin, whose storage no other App reaches
//   (security-headers.ts says why not `data:`). For a script element,
//   `script-src` refuses it still. The policy makes no script from a
//   string, so `eval`, `new Function` and a timer's string are refused by
//   Trusted Types as well as by `script-src`. A worker has no such
//   policy, as it has none of this script: there the frame's policy alone
//   decides,
//   which refuses every string to a sink until the worker makes its own
//   `default`, and then `script-src` and `worker-src` still do.
// - Each WebRTC interface becomes an undefined, non-configurable property
//   of the window, so no script gets it back there.
// - `createElement`, `createElementNS` and `createDocument` convert their
//   arguments once, call the browser's own, and refuse what came out when
//   it is a nested document by its local name or its interface, read with
//   getters taken at start: a namespace prefix (`x:iframe`), a name whose
//   `toString` answers differently each time, or a customized built-in
//   all end there.
// - The nested documents' interfaces are taken at start and replaced
//   with stand-ins that construct nothing (React reads
//   `window.HTMLIFrameElement` with `instanceof`, which they still
//   answer): no class can extend them. `XSLTProcessor`, which makes
//   markup into nodes without the parser, is gone.
// - `document.execCommand("insertHTML")` is refused, and so is the
//   Sanitizer API (`setHTML` on an element or a shadow root,
//   `Document.parseHTML`), which builds elements with a parser of its own
//   that Trusted Types doesn't govern, and whose configuration can be
//   widened to make a `<link>` with an address; `Document.parseHTMLUnsafe`
//   too, whatever Trusted Types does with it.
// - An element's `contentWindow` and `contentDocument` answer null.
// - `document.open`, `write` and `writeln` are refused: opening the
//   document again clears every listener of the document and the
//   window, these guards' among them, and Trusted Types covers only the
//   markup `write` takes, not an `open()` with none. Nothing else a
//   script can do resets them in place: a navigation leaves the page's
//   code behind (and the page stops a frame that leaves), and reloading
//   runs this script again.
// - Nor can a `<link>` it makes have an address: a `preconnect` opens a
//   connection to whatever address it names, a lookup and a handshake
//   that carry the name out, which neither this policy nor
//   `X-DNS-Prefetch-Control` governs. Making a link stays allowed, as
//   the kit's module loader makes one as it loads, only to ask which
//   `rel` the browser supports; giving one an `href` is refused, by
//   its property and every way an attribute is set, so a link connects
//   nowhere. Pages style with the kit, and load nothing a link would.
// - Markup pasted or dropped never becomes nodes: the window's first
//   capturing listener cancels the browser's own handling of every
//   `paste` and `drop`, before anything about it is read, so it holds
//   whatever the event says it carries. It asks neither where nor what:
//   at the window, an event from inside a shadow root names its host,
//   and WebKit pasted markup that a check of the event's types let
//   through. A paste's plain text is inserted instead, into whatever
//   has focus (nothing, when nothing editable does), so a page's
//   fields take text, formatting dropped; a drop inserts nothing. The
//   page's own listeners still hear both, and read their files. The
//   text goes in only after the page's listeners on its elements, from
//   a bubbling listener on the window, and not at all when the page cancelled the paste itself
//   (its own `preventDefault`, as a field that splits pasted tags
//   calls, or `returnValue = false`) or stopped it on the way: a page
//   that handles a paste gets the text once, its way. To the page,
//   both events look as the browser handed them: not cancelled until it
//   cancels them itself (`defaultPrevented`). A paste listener the
//   page puts on the window itself comes after the insertion, and
//   cancelling there is too late for it. A dropped file reaches a file
//   field only through the field's own drop handler (the kit's has one).
// - No link is followed, here or in a new tab. A sandboxed frame opens
//   no new tab, but WebKit looked up and connected to the host of a
//   clicked link to one before refusing it (one connection, no request:
//   a host name of the page's choosing carries data out), and Chromium
//   and Firefox opened links on a middle, Command or Shift click. So the
//   window's first capturing listeners cancel, and show the page as not
//   cancelled (as a paste; cancelling can't be undone):
//   - every `auxclick`: no click but the primary one has a default
//     action a page needs (middle-click scrolling and the context menu are
//     other events);
//   - every `click` whose path holds what a browser may follow: an `a`
//     or `area`, an SVG `use` (its copy, which may hold a link, sits in
//     a closed shadow root of the browser's own, out of the path), any
//     MathML element (Firefox follows MathML's `href`), or any element
//     with an `href` attribute, in no namespace or XLink's; whatever its
//     target: markup sets one past any setter, a `<base>` made by script
//     sets one, a target holding a newline and a "<" reads as `_blank`,
//     and the page can change any of them while the click is on its way;
//   - every `click` with Control, Command, Shift or Alt held whose path
//     holds no form control (`input`, `textarea`, `select`, `option`,
//     `button`, `label`), so a kind of link not listed here opens no tab
//     either, while Shift and Command clicks in forms work.
//   For the path to hold every link the page makes, every shadow root is
//   open (one asked for closed too) and `setHTMLUnsafe` takes no markup
//   that declares one. A click script makes that passes such an element
//   where these listeners can't cancel it (one that can't be cancelled,
//   or won't reach the document: an element not in it, which WebKit
//   follows too, or an event kept inside a shadow root) isn't dispatched,
//   and `click()` and `dispatchEvent` answer as for a cancelled click, so
//   a package's "save as file" fails quietly: this guard cancels a
//   download link's click as any other's, whatever the sandbox allows. A link to a part of this document still
//   scrolls there and moves focus as a browser does (to the part if it
//   takes focus, else away, with the selection at the part, where
//   Chromium and Firefox start the next Tab), found as a browser finds
//   it (an id, else an `a` by name, as written and then decoded; SVG's
//   `xlink:href` too), from a bubbling listener on the window unless the
//   page cancelled the click, without changing the frame's address:
//   WebKit counts that as a load of the frame, which the page stops. So
//   a page routes with its router (memory history), never by the
//   address's fragment. A form with a target sends nothing
//   (`form-action 'none'`) and `window.open` opens nothing (no
//   `allow-popups`). A person can still open a link they see from the
//   browser's own menu, as they can copy its address, or drag one out.
//   In the code: a script click's way is walked as the browser takes it
//   (a node's slot, else its parent node, else a shadow root's host when
//   the event crosses), and `dispatchEvent` answers `false` for a
//   cancelable click it doesn't dispatch, `true` for one that isn't.
//
// All of it is one closure, so nothing it keeps is reachable from the
// page's code. A classic script's top-level `const` is a binding of the
// realm's global scope, which every later script and module resolves a
// free name against (a page's `declare const createElement` compiles
// away and then reads it): the browser's own methods kept there would
// hand the page a way past every lock. Inside the closure they exist
// only for the wrappers that use them. That, the locks being
// non-configurable, and the frame's policy are the boundary. The
// pages' lint rules against WebRTC (@grasp-os/compiler's page-rules.ts)
// only tell an author early; they read source, which a page can always
// spell some other way, and nothing relies on them.

/**
 * A function, as script text, that forgets what its document's origin kept
 * in this browser (its storage of every kind but cookies, which script
 * can't reach here: app-hosts.ts) and settles once it has, each part
 * whether or not the rest could: an App's address before a session not
 * its own runs there (`entering`, below).
 */
const storageWipe = `async () => {
  await Promise.allSettled([
    (async () => {
      localStorage.clear();
    })(),
    (async () => {
      sessionStorage.clear();
    })(),
    (async () => {
      // Each deletion settles once it is done, refused or blocked by
      // another tab's open connection (which it then waits out).
      await Promise.allSettled(
        (await indexedDB.databases()).map(
          ({ name }) =>
            new Promise((settle) => {
              const deleting = indexedDB.deleteDatabase(name);
              deleting.onsuccess = settle;
              deleting.onerror = settle;
              deleting.onblocked = settle;
            })
        )
      );
    })(),
    (async () => {
      for (const name of await caches.keys()) {
        await caches.delete(name);
      }
    })(),
    (async () => {
      const root = await navigator.storage.getDirectory();
      for await (const name of root.keys()) {
        await root.removeEntry(name, { recursive: true });
      }
    })(),
  ]);
}`;

/** The tags whose names the `default` policy refuses markup for (above). */
const markupRefused = [
  ...pageNestedDocuments,
  "frameset",
  "link",
  "meta",
  "base",
];

const bootstrap = `"use strict";
(() => {
// Core's own links, which asked for the build's modules as the document
// was read, go before any code of the page's runs: none is left with an
// address for the page to point elsewhere. Their modules still load.
for (const link of document.querySelectorAll('link[rel="modulepreload"]')) {
  link.remove();
}
const apply = Reflect.apply;
const enforced = (() => {
  try {
    document.createElement("div").innerHTML = "<b></b>";
    return false;
  } catch {
    return true;
  }
})();
// Descriptors with no prototype: \`Object.defineProperty\` reads \`get\`,
// \`set\` and \`writable\` through one, which the page's code can fill.
// Taken now, as the other intrinsics: \`relayed\` locks after the start.
const define = Object.defineProperty;
const describe = Object.getOwnPropertyDescriptor;
const lock = (target, name, descriptor) => {
  if (describe(target, name)?.configurable !== false) {
    define(target, name, { __proto__: null, ...descriptor, enumerable: false, configurable: false });
  }
};
for (const name of ${JSON.stringify(pagePeerInterfaces)}) {
  lock(window, name, { value: undefined, writable: false });
}
// No cookie of the page's own: one script writes could be set for the
// whole domain the Apps' addresses share, and reach every App's.
lock(Document.prototype, "cookie", { get: () => "", set: () => {} });
lock(window, "cookieStore", { value: undefined, writable: false });
// No service worker either: one would keep answering for the App's
// address after the App changed (core answers it no script anyway).
lock(Navigator.prototype, "serviceWorker", { get: () => undefined });
const refusedNames = new Set(${JSON.stringify(pageNestedDocuments)});
const nestedInterfaces = ${JSON.stringify(pageNestedInterfaces)}.flatMap((name) => {
  const found = Object.getOwnPropertyDescriptor(window, name)?.value;
  return typeof found === "function" ? [[name, found]] : [];
});
const localNameOf = Object.getOwnPropertyDescriptor(Element.prototype, "localName").get;
const rootOf = Object.getOwnPropertyDescriptor(Document.prototype, "documentElement").get;
// Every intrinsic the locks use at call time is taken now: the page's
// code may replace \`String\`, \`Set.prototype.has\` or \`Array.prototype.some\`.
const toText = String;
const toLower = String.prototype.toLowerCase;
const hasInstance = Function.prototype[Symbol.hasInstance];
const has = Set.prototype.has;
const some = Array.prototype.some;
const Refusal = DOMException;
const isRefused = (node) =>
  node !== null &&
  typeof node === "object" &&
  (apply(has, refusedNames, [apply(toLower, toText(apply(localNameOf, node, [])), [])]) ||
    apply(some, nestedInterfaces, [(entry) => apply(hasInstance, entry[1], [node])]));
const codeAt = String.prototype.charCodeAt;
const fromCode = String.fromCharCode;
const startsWith = String.prototype.startsWith;
const markupRefused = new Set(${JSON.stringify(markupRefused)});
// Each name a tag of \`text\` could have, read as the parsers read it: from
// a "<" (and an end tag's "/") to a space or control character, "/", ">"
// or the next "<", each part of a prefixed name on its own.
const markupAllowed = (text) => {
  for (let at = 0; at < text.length; at += 1) {
    if (apply(codeAt, text, [at]) !== 60) {
      continue;
    }
    let part = "";
    for (let next = at + 1; ; next += 1) {
      const code = next < text.length ? apply(codeAt, text, [next]) : 62;
      if (code <= 32 || code === 127 || code === 47 || code === 58 || code === 60 || code === 62) {
        if (apply(has, markupRefused, [part]) || apply(startsWith, part, ["!entity"])) {
          return false;
        }
        if (code !== 58 && !(code === 47 && part === "")) {
          break;
        }
        part = "";
      } else {
        part += apply(fromCode, null, [code >= 65 && code <= 90 ? code + 32 : code]);
      }
    }
  }
  return true;
};
if (enforced) {
  trustedTypes.createPolicy("default", {
    __proto__: null,
    createHTML: (text) => (markupAllowed(text) ? text : null),
    // As \`worker-src\`: a worker from \`blob:\` alone.
    createScriptURL: (address) => (apply(startsWith, address, ["blob:"]) ? address : null),
  });
}
const refuse = () => {
  throw new Refusal("A page makes no nested document, and no link with an address.", "NotSupportedError");
};
const asName = (value) => (value === null || value === undefined ? value : toText(value));
const createElement = Document.prototype.createElement;
const createElementNS = Document.prototype.createElementNS;
const createDocument = DOMImplementation.prototype.createDocument;
const execCommand = Document.prototype.execCommand;
lock(Document.prototype, "createElement", {
  writable: false,
  value: function (tag, options) {
    const made = apply(createElement, this, [toText(tag), options]);
    return isRefused(made) ? refuse() : made;
  },
});
lock(Document.prototype, "createElementNS", {
  writable: false,
  value: function (namespace, tag, options) {
    const made = apply(createElementNS, this, [asName(namespace), toText(tag), options]);
    return isRefused(made) ? refuse() : made;
  },
});
lock(DOMImplementation.prototype, "createDocument", {
  writable: false,
  value: function (namespace, tag, doctype) {
    const made = apply(createDocument, this, [asName(namespace), asName(tag), doctype]);
    return isRefused(apply(rootOf, made, [])) ? refuse() : made;
  },
});
for (const owner of [Document.prototype, globalThis.HTMLDocument?.prototype]) {
  for (const name of ["open", "write", "writeln"]) {
    if (owner !== undefined && Object.hasOwn(owner, name)) {
      lock(owner, name, { writable: false, value: refuse });
    }
  }
}
lock(Document.prototype, "execCommand", {
  writable: false,
  value: function (command, showUI, value) {
    const asked = toText(command);
    return apply(toLower, asked, []) === "inserthtml" ? refuse() : apply(execCommand, this, [asked, showUI, value]);
  },
});
for (const [name, found] of nestedInterfaces) {
  for (const member of ["contentWindow", "contentDocument"]) {
    if (member in found.prototype) {
      lock(found.prototype, member, { get: () => null });
    }
  }
  if ("getSVGDocument" in found.prototype) {
    lock(found.prototype, "getSVGDocument", { writable: false, value: () => null });
  }
  const standIn = function () {
    refuse();
  };
  lock(standIn, Symbol.hasInstance, { writable: false, value: (node) => apply(hasInstance, found, [node]) });
  lock(window, name, { value: standIn, writable: false });
}
lock(window, "XSLTProcessor", { value: undefined, writable: false });
for (const [owner, name] of [[Element.prototype, "setHTML"], [globalThis.ShadowRoot?.prototype, "setHTML"], [Document, "parseHTML"], [Document, "parseHTMLUnsafe"]]) {
  if (owner !== undefined && typeof owner[name] === "function") {
    lock(owner, name, { writable: false, value: refuse });
  }
}
const attrNameOf = Object.getOwnPropertyDescriptor(Attr.prototype, "localName").get;
const endsWith = String.prototype.endsWith;
const isLink = (node) => apply(toLower, toText(apply(localNameOf, node, [])), []) === "link";
const isAddress = (name) => {
  const lower = apply(toLower, toText(name), []);
  return lower === "href" || apply(endsWith, lower, [":href"]);
};
// Fixed parameters and literal arrays only: a rest array's missing
// index would read, and its write would call, whatever the page put on
// Array.prototype at that index.
const setAttribute = Element.prototype.setAttribute;
const setAttributeNS = Element.prototype.setAttributeNS;
const toggleAttribute = Element.prototype.toggleAttribute;
lock(Element.prototype, "setAttribute", {
  writable: false,
  value: function (name, value) {
    const named = toText(name);
    return isLink(this) && isAddress(named) ? refuse() : apply(setAttribute, this, [named, value]);
  },
});
lock(Element.prototype, "setAttributeNS", {
  writable: false,
  value: function (namespace, name, value) {
    const named = toText(name);
    return isLink(this) && isAddress(named) ? refuse() : apply(setAttributeNS, this, [namespace, named, value]);
  },
});
lock(Element.prototype, "toggleAttribute", {
  writable: false,
  value: function (name, force) {
    const named = toText(name);
    // A force left out is not one given as undefined: the browser counts.
    const passed = arguments.length > 1 ? [named, force] : [named];
    return isLink(this) && isAddress(named) ? refuse() : apply(toggleAttribute, this, passed);
  },
});
for (const [owner, name] of [[Element.prototype, "setAttributeNode"], [Element.prototype, "setAttributeNodeNS"], [NamedNodeMap.prototype, "setNamedItem"], [NamedNodeMap.prototype, "setNamedItemNS"]]) {
  const set = owner[name];
  lock(owner, name, {
    writable: false,
    value: function (attr) {
      return isAddress(apply(attrNameOf, attr, [])) ? refuse() : apply(set, this, [attr]);
    },
  });
}
const linkHref = Object.getOwnPropertyDescriptor(HTMLLinkElement.prototype, "href");
lock(HTMLLinkElement.prototype, "href", { get: linkHref.get, set: refuse });
const listen = EventTarget.prototype.addEventListener;
const unlisten = EventTarget.prototype.removeEventListener;
const preventDefault = Event.prototype.preventDefault;
const getData = DataTransfer.prototype.getData;
const clipboardOf = Object.getOwnPropertyDescriptor(ClipboardEvent.prototype, "clipboardData").get;
const weakAdd = WeakSet.prototype.add;
const weakHas = WeakSet.prototype.has;
// Cancels the browser's own handling of a paste or drop, and shows the
// page the event as if nothing had: its cancelling, by any of the
// event's ways, is recorded for the paste's insertion to read.
const cancelledByPage = new WeakSet();
const shield = (event) => {
  apply(preventDefault, event, []);
  const cancel = () => {
    apply(weakAdd, cancelledByPage, [event]);
  };
  const cancelled = () => apply(weakHas, cancelledByPage, [event]);
  define(event, "preventDefault", { __proto__: null, value: cancel });
  define(event, "defaultPrevented", { __proto__: null, get: cancelled });
  define(event, "returnValue", {
    __proto__: null,
    get: () => !cancelled(),
    set: (value) => {
      if (!value) {
        cancel();
      }
    },
  });
};
apply(listen, window, ["paste", shield, true]);
apply(listen, window, ["drop", shield, true]);
apply(listen, window, ["paste", (event) => {
  if (apply(weakHas, cancelledByPage, [event])) {
    return;
  }
  const data = apply(clipboardOf, event, []);
  const text = data === null ? "" : apply(getData, data, ["text/plain"]);
  // Nothing to insert (an image, a file) replaces no selection either.
  if (text !== "") {
    apply(execCommand, document, ["insertText", false, text]);
  }
}, false]);
const attachShadow = Element.prototype.attachShadow;
lock(Element.prototype, "attachShadow", {
  writable: false,
  value: function (init) {
    return apply(attachShadow, this, [{ __proto__: null, ...init, mode: "open" }]);
  },
});
const includes = String.prototype.includes;
for (const owner of [Element.prototype, globalThis.ShadowRoot?.prototype]) {
  const setUnsafe = owner?.setHTMLUnsafe;
  if (typeof setUnsafe === "function") {
    lock(owner, "setHTMLUnsafe", {
      writable: false,
      value: function (html, options) {
        const text = toText(html);
        if (apply(includes, apply(toLower, text, []), ["shadowroot"])) {
          throw new Refusal("A page declares no shadow root in markup.", "NotSupportedError");
        }
        return apply(setUnsafe, this, [text, options]);
      },
    });
  }
}
const getter = (owner, name) => Object.getOwnPropertyDescriptor(owner, name).get;
const namespaceOf = getter(Element.prototype, "namespaceURI");
const hasAttributeNS = Element.prototype.hasAttributeNS;
const followable = (node) => {
  try {
    const name = apply(toLower, apply(localNameOf, node, []), []);
    return (
      name === "a" ||
      name === "area" ||
      name === "use" ||
      apply(namespaceOf, node, []) === "http://www.w3.org/1998/Math/MathML" ||
      apply(hasAttributeNS, node, [null, "href"]) ||
      apply(hasAttributeNS, node, ["http://www.w3.org/1999/xlink", "href"])
    );
  } catch {
    return false;
  }
};
const controls = new Set(["input", "textarea", "select", "option", "button", "label"]);
const isControl = (node) => {
  try {
    return apply(has, controls, [apply(toLower, apply(localNameOf, node, []), [])]);
  } catch {
    return false;
  }
};
const pathOf = Event.prototype.composedPath;
const linkOf = (event) => {
  const path = apply(pathOf, event, []);
  for (let at = 0; at < path.length; at += 1) {
    if (followable(path[at])) {
      return path[at];
    }
  }
  return null;
};
const keyOf = (name) => getter(MouseEvent.prototype, name);
const modifiers = [keyOf("ctrlKey"), keyOf("metaKey"), keyOf("shiftKey"), keyOf("altKey")];
const opensTab = (event) => {
  let held = false;
  for (let at = 0; at < modifiers.length; at += 1) {
    try {
      held = held || apply(modifiers[at], event, []);
    } catch {}
  }
  if (!held) {
    return false;
  }
  const path = apply(pathOf, event, []);
  for (let at = 0; at < path.length; at += 1) {
    if (isControl(path[at])) {
      return false;
    }
  }
  return true;
};
apply(listen, window, ["click", (event) => {
  if (linkOf(event) !== null || opensTab(event)) {
    shield(event);
  }
}, true]);
apply(listen, window, ["auxclick", shield, true]);
const getAttribute = Element.prototype.getAttribute;
const getAttributeNS = Element.prototype.getAttributeNS;
const byId = Document.prototype.getElementById;
const byName = Document.prototype.getElementsByName;
const itemOf = NodeList.prototype.item;
const lengthOf = getter(NodeList.prototype, "length");
const scrollIntoView = Element.prototype.scrollIntoView;
const scrollTo = window.scrollTo;
const activeOf = getter(Document.prototype, "activeElement");
const focusers = [HTMLElement.prototype.focus, SVGElement.prototype.focus];
const blurrers = [HTMLElement.prototype.blur, SVGElement.prototype.blur];
const selectionOf = window.getSelection;
const collapse = Selection.prototype.collapse;
const callAny = (methods, node, args) => {
  for (let at = 0; at < methods.length; at += 1) {
    try {
      apply(methods[at], node, args);
      return;
    } catch {}
  }
};
const slice = String.prototype.slice;
const decode = decodeURIComponent;
const partNamed = (name) => {
  const found = apply(byId, document, [name]);
  if (found !== null) {
    return found;
  }
  const named = apply(byName, document, [name]);
  for (let at = 0; at < apply(lengthOf, named, []); at += 1) {
    const node = apply(itemOf, named, [at]);
    if (apply(toLower, apply(localNameOf, node, []), []) === "a") {
      return node;
    }
  }
  return null;
};
apply(listen, window, ["click", (event) => {
  const link = linkOf(event);
  const href = link === null ? null : apply(getAttribute, link, ["href"]) ?? apply(getAttributeNS, link, ["http://www.w3.org/1999/xlink", "href"]);
  if (href === null || !apply(startsWith, href, ["#"]) || apply(weakHas, cancelledByPage, [event])) {
    return;
  }
  const fragment = apply(slice, href, [1]);
  let decoded = fragment;
  try {
    decoded = decode(fragment);
  } catch {}
  const part = partNamed(fragment) ?? partNamed(decoded);
  if (part !== null) {
    apply(scrollIntoView, part, []);
    callAny(focusers, part, [{ __proto__: null, preventScroll: true }]);
    if (apply(activeOf, document, []) !== part) {
      callAny(blurrers, apply(activeOf, document, []), []);
      apply(collapse, apply(selectionOf, window, []), [part, 0]);
    }
  } else if (decoded === "" || apply(toLower, decoded, []) === "top") {
    apply(scrollTo, window, [0, 0]);
  }
}, false]);
const parents = [getter(Element.prototype, "assignedSlot"), getter(Text.prototype, "assignedSlot"), getter(Node.prototype, "parentNode"), getter(ShadowRoot.prototype, "host")];
const parentOf = (node, composed) => {
  for (let at = 0; at < (composed ? 4 : 3); at += 1) {
    try {
      const found = apply(parents[at], node, []);
      if (found) {
        return found;
      }
    } catch {}
  }
  return null;
};
const unguarded = (node, cancelable, composed) => {
  let link = false;
  let root = node;
  for (let at = node; at !== null; at = parentOf(at, composed)) {
    link = link || followable(at);
    root = at;
  }
  return link && (!cancelable || root !== document);
};
const click = HTMLElement.prototype.click;
lock(HTMLElement.prototype, "click", {
  writable: false,
  value: function () {
    return unguarded(this, true, true) ? undefined : apply(click, this, []);
  },
});
const dispatch = EventTarget.prototype.dispatchEvent;
const typeOf = getter(Event.prototype, "type");
const cancelableOf = getter(Event.prototype, "cancelable");
const composedOf = getter(Event.prototype, "composed");
lock(EventTarget.prototype, "dispatchEvent", {
  writable: false,
  value: function (event) {
    const type = apply(typeOf, event, []);
    if (type === "click" || type === "auxclick") {
      const cancelable = apply(cancelableOf, event, []);
      if (unguarded(this, cancelable, apply(composedOf, event, []))) {
        return !cancelable;
      }
    }
    return apply(dispatch, this, [event]);
  },
});
const post = MessagePort.prototype.postMessage;
const startPort = MessagePort.prototype.start;
const Channel = MessageChannel;
const repeatOf = getter(KeyboardEvent.prototype, "repeat");
const buttonOf = getter(MouseEvent.prototype, "button");
const activation = navigator.userActivation;
const activeNowOf = getter(UserActivation.prototype, "isActive");
const load = new URLSearchParams(location.search).get("load");
// What core said of this document, read once and taken out of it, with
// the value its open handed this script alone (\`binding\`, which the
// entry shows): no code of the page's finds it in the document after.
const said = document.getElementById("page");
const bundle = JSON.parse(said.textContent);
const binding = bundle.binding;
said.remove();
// What this tab's last document of the address named its window, which the
// next one reads: never the last person's.
window.name = "";
// Its spent code goes from its own address as well.
const opened = new URL(location.href);
opened.searchParams.delete("code");
apply(History.prototype.replaceState, history, [null, "", opened.href]);
// What the entry uses, taken before any code of the page's runs: none of
// it read through a prototype the page's code could fill.
const send = fetch;
const toJson = Response.prototype.json;
const okOf = Object.getOwnPropertyDescriptor(Response.prototype, "ok").get;
const then = Promise.prototype.then;
const stringify = JSON.stringify;
// Enters the App's address with the key the page's start handed over
// (core's app-hosts.ts), unless this document's open was entered already:
// core has the browser clear what the address kept and answers a seal;
// this script forgets what the address kept itself as well, before any of
// the page's code runs, and only then hands the seal back, for the cookie.
// Then the build's own modules are asked for at once, as the document's
// links ask for the kit's: only now, with the address's cookie.
const after = (promise, fulfilled, rejected) => apply(then, promise, [fulfilled, rejected]);
// What this tab kept at the address (\`sessionStorage\`) is this tab's
// alone: an entry in another tab, which forgot all the address kept
// origin-wide, never reached it. So the tab is marked once it forgot it,
// with the mark core gives this person's session at this address (one
// no code here can make for anyone else), and an entered open forgets
// the tab's again unless the mark is there. A mark gone, changed or
// unreadable (no \`sessionStorage\`) is only one forgetting more.
const tabStorage = (
  Object.getOwnPropertyDescriptor(window, "sessionStorage") ??
  Object.getOwnPropertyDescriptor(Window.prototype, "sessionStorage")
)?.get;
const readItem = Storage.prototype.getItem;
const writeItem = Storage.prototype.setItem;
const clearItems = Storage.prototype.clear;
// A name of Grasp's own, which no App's would take for its own.
const tabMarkKey = "__grasp_reserved_tab_mark";
const tabMarked = () => {
  try {
    return apply(readItem, apply(tabStorage, window, []), [tabMarkKey]) === bundle.mark;
  } catch {
    return false;
  }
};
const markTab = (forget) => {
  try {
    const tab = apply(tabStorage, window, []);
    if (forget) {
      apply(clearItems, tab, []);
    }
    apply(writeItem, tab, [tabMarkKey, bundle.mark]);
  } catch {
    // No storage of the tab's: nothing kept in it to forget.
  }
};
const posted = (address, body) =>
  after(
    apply(send, window, [address, {
      __proto__: null,
      method: "POST",
      headers: { __proto__: null, "content-type": "application/json" },
      body: apply(stringify, JSON, [body]),
    }]),
    (answer) => {
      if (apply(okOf, answer, []) !== true) {
        throw new Error("The page's frame wasn't let in.");
      }
      return apply(toJson, answer, []);
    }
  );
const entering = (key) =>
  after(
    bundle.entered
      ? Promise.resolve(markTab(!tabMarked()))
      : after(posted("${pageEnterPath}", { __proto__: null, key, binding }), (answer) =>
          after((${storageWipe})(), () => {
            markTab(true);
            return posted("${pageEnteredPath}", { __proto__: null, seal: answer.seal, binding });
          })
        ),
    () => {
    for (const { address, integrity } of bundle.preload) {
      const link = apply(createElement, document, ["link"]);
      link.rel = "modulepreload";
      link.integrity = integrity;
      // The browser's own setter, which the locks below refuse the page.
      apply(linkHref.set, link, [address]);
      document.head.append(link);
      link.remove();
    }
  });
// The person's acts, on \`port\`: \`true\` for a trusted click of the
// primary button, at most one a task; \`false\` for every trusted press,
// which drops an act not yet spent.
const reportActs = (port) => {
  // This task's click is taken: by a click already (a label's click and
  // the click it passes on to its control are one act), or by a key's
  // repeat (a held Enter clicks in its repeat's task). Cleared by the
  // next press or key's release, another task's (a held Space clicks as
  // it is let go), or a message of this script's own channel, a task
  // later (a browser may run input before that message).
  let taken = false;
  const { port1: taskEnd, port2: taskEnded } = new Channel();
  apply(listen, taskEnded, ["message", () => {
    taken = false;
  }]);
  apply(startPort, taskEnded, []);
  const endTask = () => {
    taken = true;
    apply(post, taskEnd, [null]);
  };
  const pressed = (event) => {
    if (event.isTrusted !== true) {
      return;
    }
    taken = false;
    apply(post, port, [false]);
    if (apply(typeOf, event, []) === "keydown" && apply(repeatOf, event, []) === true) {
      endTask();
    }
  };
  const released = (event) => {
    if (event.isTrusted === true) {
      taken = false;
    }
  };
  const clicks = (event) => {
    if (event.isTrusted !== true || taken || apply(buttonOf, event, []) !== 0) {
      return;
    }
    apply(post, port, [true]);
    endTask();
  };
  apply(listen, window, ["pointerdown", pressed, true]);
  apply(listen, window, ["keydown", pressed, true]);
  apply(listen, window, ["keyup", released, true]);
  apply(listen, window, ["click", clicks, true]);
};
// The port the page's code gets for the bridge on \`port\`, the page's:
// text and the end of the session (\`null\`), passed on both ways. Out at
// once, by the port's own \`postMessage\`, which the page's code can't
// replace (what the port delivers otherwise reaches nothing): a message
// takes its place on \`port\` among the acts \`reportActs\` posts as it is
// sent, the ask a click's handler makes after that click's \`true\`. Where
// the person acts (\`acting\`), what the frame sends once its own
// activation has ended goes after a word that it ended (\`false\`), which
// drops every act before it: a save or a link asked long after its click
// pays with no act.
const relayed = (port, acting) => {
  const { port1, port2 } = new Channel();
  lock(port2, "postMessage", {
    value: (data) => {
      if (typeof data !== "string" && data !== null) {
        return;
      }
      if (acting && apply(activeNowOf, activation, []) !== true) {
        apply(post, port, [false]);
      }
      apply(post, port, [data]);
    },
    writable: false,
  });
  apply(listen, port, ["message", (event) => {
    const data = apply(dataOf, event, []);
    if (typeof data === "string" || data === null) {
      apply(post, port1, [data]);
    }
  }]);
  apply(startPort, port1, []);
  apply(startPort, port, []);
  return port2;
};
// A card picture's frame (a preview build with two ports) stands its clock
// still so the picture is the same each time: best effort, \`Intl\`,
// \`performance\` and \`Temporal\` keep the real time.
const standStill = () => {
  const Clock = Date;
  const at = ${pictureMoment};
  const Still = function (...args) {
    return new.target === undefined
      ? apply(Clock.prototype.toString, new Clock(at), [])
      : Reflect.construct(Clock, args.length === 0 ? [at] : args, new.target);
  };
  Still.prototype = Clock.prototype;
  Still.now = () => at;
  Still.parse = Clock.parse;
  Still.UTC = Clock.UTC;
  lock(Clock.prototype, "constructor", { value: Still, writable: false });
  lock(window, "Date", { value: Still, writable: false });
};
const start = (event) => {
  const data = apply(dataOf, event, []);
  const ports = apply(portsOf, event, []);
  const pictured = ports.length === 2 && bundle.preview === true;
  if (
    apply(sourceOf, event, []) !== parent ||
    apply(originOf, event, []) !== bundle.host ||
    data?.type !== "${pageFrameMessage}" ||
    data.load !== load ||
    data.artifact !== bundle.artifact ||
    typeof data.key !== "string" ||
    (ports.length !== 1 && !pictured)
  ) {
    return;
  }
  // Nothing after this listener hears the start, which carries the key:
  // not one another frame of this address beside it on the page put on
  // this window.
  apply(stopNow, event, []);
  apply(unlisten, window, ["message", start, true]);
  if (pictured) {
    standStill();
  }
  // Nobody acts in a picture.
  if (!pictured) {
    reportActs(ports[0]);
  }
  after(
    entering(data.key),
    () => {
      // Only once let in: its packages' stylesheets, which it imports
      // from the App's directory, are served only to a frame let in.
      const style = apply(createElement, document, ["style"]);
      style.textContent = bundle.css;
      document.head.append(style);
      return after(import(bundle.runtime), (runtime) =>
        runtime.runPage(
          relayed(ports[0], !pictured),
          bundle.entry,
          { load, artifact: bundle.artifact, generation: data.generation, host: bundle.host },
          bundle.build,
          ...(pictured ? [ports[1]] : [])
        )
      );
    },
    // Not let in: the page hears it now, rather than wait out its time.
    () => page.postMessage({ type: "${pageFrameNotEntered}", load }, bundle.host)
  );
};
// A message from any window but the page, or the frame's own (which
// libraries post to themselves to schedule work), never reaches the
// page's code: another App's frame on the same page (a side panel)
// could otherwise hand it what it read, for its own App to send on. This
// closes the overt way between two Apps' frames, not every covert one:
// two Apps whose builders collude, shown side by side, can still signal
// through what the tab shares (its history's length, timing). What they
// pass on then still leaves only through the second App's own grants,
// which an admin gave it, each call audited.
const sourceOf = Object.getOwnPropertyDescriptor(MessageEvent.prototype, "source").get;
const originOf = Object.getOwnPropertyDescriptor(MessageEvent.prototype, "origin").get;
const dataOf = Object.getOwnPropertyDescriptor(MessageEvent.prototype, "data").get;
const portsOf = Object.getOwnPropertyDescriptor(MessageEvent.prototype, "ports").get;
const stopNow = Event.prototype.stopImmediatePropagation;
const page = parent;
const own = window;
apply(listen, window, ["message", (event) => {
  const source = apply(sourceOf, event, []);
  if (source !== page && source !== own) {
    apply(stopNow, event, []);
  }
}, true]);
// The App's address's page that forgets (app-hosts.ts): this script, all
// its locks in place, forgets what the address kept, says so, and runs
// nothing else.
if (bundle.forget === true) {
  (${storageWipe})().then(() => page.postMessage("${pageFrameForgotten}", bundle.host));
  return;
}
if (enforced) {
  // In the capture phase, before any other listener of this window's.
  apply(listen, window, ["message", start, true]);
}
// The page asks after a \`load\` of the frame whether this document is
// still the one it started (a link to a part of it fires one in WebKit):
// only this document answers, as no other loads this script with this
// load's start (page-host.ts).
apply(listen, window, ["message", (event) => {
  const data = apply(dataOf, event, []);
  if (apply(sourceOf, event, []) === page && apply(originOf, event, []) === bundle.host && data?.type === "${pageFramePing}" && data.load === load) {
    page.postMessage({ type: "${pageFramePong}", load }, bundle.host);
  }
}]);
page.postMessage({ type: "${pageFrameReady}", load, supported: enforced }, bundle.host);
})();`;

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
  { preview }: Pick<FrameManifest, "preview">,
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
// (app-hosts.ts `openFrame`, the draft as it is now alone) is served with a
// directory other than its own build's; a version opened read-only is
// staged in a scope of its own (`previewFrame`). The ways it could fail,
// and what closes each:
//
// - The production frame's directory holds more than its build: its
//   scope is its artifact, the hash of exactly its code, and a preview's
//   build has an artifact of its own profile and preview, never one a
//   production frame is staged under (pages.ts, `previewFrame`). A frame
//   whose scope isn't its own artifact runs only if it takes updates.
// - The frame runs a module of another App, another chat, or a release
//   revoked since: the directory is its own preview's scope, on the
//   draft's own address, and core serves a module there only with its
//   MAC over its App, address and scope (`pageModuleResponse`), which only staging
//   the preview's own draft puts there (chats-rpc.ts, which refuses
//   anyone who doesn't build the App).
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
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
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
      (await isStagedMac(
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

/**
 * The kit files the published build staged as `frame` loads, when it is
 * staged in full and recently (`frameStaged`), its manifest core's
 * (`manifestOf`, which deletes one that isn't, so it is staged again) and
 * of a published build in a scope of its own; undefined otherwise. One
 * read of the manifest, its mark and its text together.
 */
const stagedKitFiles = async (
  env: Env,
  frame: string,
  now: Date
): Promise<string[] | undefined> => {
  const key = frameKey(frame);
  // Its mark made beside the read: nothing that throws comes between the
  // body and its reader.
  const [vouch, stored] = await Promise.all([
    stagedMac(env, stagedPurpose, frame),
    env.FILES.get(key),
  ]);
  if (stored === null || !isStaged(stored, vouch, { held: false, now })) {
    await stored?.body.cancel();
    return undefined;
  }
  const manifest = await manifestOf(env, stored, key, frame);
  if (manifest === null || manifest.preview || manifest.scope !== frame) {
    return undefined;
  }
  return [...new Set(Object.values(manifest.kit))];
};

/**
 * Keeps App `app`'s published build of `artifact` where its frame loads
 * it, as `stageFrame` does, from what its release sealed (app-releases.ts
 * `sealedPages`), under the App's own frame of it (`publishedFrame`),
 * which it answers. A build staged already (`stagedKitFiles`) reads none
 * of its code: each kit file it loads that isn't archived is put back
 * from the release's artifact of it (`kitFile`, `archiveKitFiles`).
 * Otherwise (its first open, or its frame expired, swept or dropped as
 * not what core staged) its code is read (`read`), hashed and parsed, and
 * staged, once for every open of it at once in this isolate
 * (`stageBuild`), so its pages are read once; what is refused is refused
 * to each. Its package files are named where its release keeps them, its
 * artifacts (`packageGeneration`), never copied: no second copy of them.
 */
export const stageSealedFrame = async (
  env: Env,
  app: string,
  artifact: string,
  sealed: {
    read: () => Promise<SealedCode>;
    kitFile: (file: string) => Promise<ArrayBuffer | Uint8Array>;
    /** Where its release keeps the package file of `sha256`: the generation of its artifact of it. */
    packageGeneration: PackageGeneration;
  }
): Promise<string> => {
  const now = new Date();
  const frame = await publishedFrame(app, artifact);
  const staged = await stagedKitFiles(env, frame, now);
  if (staged !== undefined) {
    await archiveKitFiles(env, { files: staged, bytesOf: sealed.kitFile });
    return frame;
  }
  await stageBuild(
    env,
    frame,
    async () => {
      const code = await sealed.read();
      const files = [...new Set(Object.values(code.kit))];
      return { code, kit: { files, bytesOf: sealed.kitFile } };
    },
    { app, now, packageGeneration: sealed.packageGeneration }
  );
  return frame;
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
    integrity: kitFileIntegrity(file),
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

/** Which build a frame's document runs, for whom, and where (app-hosts.ts). */
export interface FrameDocument {
  /** The App's address: its origin, which the document's addresses are on. */
  origin: string;
  /** Grasp's own origin, the only one that may frame it and talk to it. */
  host: string;
  /** What the build is staged under (`stageFrame`, `stageSealedFrame`). */
  frame: string;
  /** What the page knows the build by, which the frame says back as it mounts. */
  artifact: string;
  /** Framed to take the draft's updates: a preview of the draft as it is now. */
  updates: boolean;
  /** Whether the App's address is its draft's: only a preview's build opens there, and only there. */
  draft: boolean;
  /**
   * Whether the open carried the cookie of the session its code is for:
   * the frame runs at once, without entering (app-hosts.ts).
   */
  entered: boolean;
  /**
   * What its open handed it to show as it enters (app-hosts.ts): its
   * start-up script's alone. None for an entered open.
   */
  binding?: string;
  /**
   * This person's session's mark at this address (app-hosts.ts
   * `tabMarkOf`): what the start-up script keeps in its tab's
   * `sessionStorage` once it forgot what the tab kept there for anyone
   * else, so an entered open forgets it again in a tab the mark isn't in.
   */
  mark: string;
  /**
   * Core's mark of the build and what its calls run on (app-hosts.ts
   * `frameMarkOf`), which the runtime names with each of them: none for
   * a build that calls nothing.
   */
  build?: string;
  /** The page's language (its `lang`). */
  language: string;
}

/**
 * The frame's document for the build `document.frame` names, under a
 * policy that runs that build's modules and nothing else; core sets its
 * other headers with everyone else's. A build core never staged (no
 * manifest) or no longer serves gets a document that runs nothing. The
 * kit's files come in its import map, by the flat names of the modules
 * they hold, and the page's module by its address. Its policy names the
 * App's directory and the kit's, on the App's own address.
 */
/**
 * The document of an App's address's page that forgets (app-hosts.ts):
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

export const pageFrameResponse = async (
  env: Env,
  document: FrameDocument
): Promise<Response> => {
  const started = Date.now();
  const { frame, origin } = document;
  const key = frameKey(frame);
  const manifest = await storedManifest(env, key, frame);
  if (manifest === undefined || manifest === null) {
    // None, or not one core staged for this build: it runs nothing.
    return refused(404);
  }
  if (manifest.preview !== document.draft) {
    // A draft's build on the published address, or the reverse.
    return refused(403);
  }
  if (manifest.scope !== frame && !(manifest.preview && document.updates)) {
    // Its modules sit in a scope shared with other builds (a preview's,
    // every write of its draft): a policy naming that directory would run
    // them too, so only a frame taking the draft's updates is served it.
    return refused(403);
  }
  // A build that bundles approved packages revoked as malware since runs
  // nothing, and isn't served.
  if (await bundlesRevoked(env, builtOn(manifest.packageGraph))) {
    return harmfulPackage();
  }
  const kit = kitOf(origin, manifest);
  const appDirectory = `${origin}${pageModulePath}/${manifest.scope}/`;
  const app = Object.values(manifest.app).map((hash) => ({
    address: `${appDirectory}${hash}.js`,
    integrity: manifest.integrity[hash] ?? "",
  }));
  // Loaded as the App's modules import them: a package's files its pages
  // never reach (a chart type, a language) stay unasked. Each is imported
  // at its address beside the App's modules, relative to the module
  // importing it, which the import map points at the name core serves it
  // under there (`packageFileResponse`).
  const packages = Object.entries(manifest.packages).flatMap(
    ([address, { sha256, generation, mac }]) =>
      mac === undefined
        ? []
        : [
            {
              file: address,
              imported: `${appDirectory}${address}.js`,
              address: `${appDirectory}${packageFileName({
                sha256,
                graph: manifest.packageGraph ?? "",
                generation,
                mac,
              })}.js`,
              integrity: packageIntegrity(sha256),
            },
          ]
  );
  // Asked for as the document opens beside the App's modules: the
  // packages' entries those import statically (`staticPackageFiles`), at
  // the address the import map points them at, which the browser loads
  // them from. The rest stay unasked until imported.
  const preloaded = new Set(manifest.preload);
  const entries = packages
    .filter(({ file }) => preloaded.has(file))
    .map(({ address, integrity: hash }) => ({ address, integrity: hash }));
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
        packages.map(({ imported, address }) => [imported, address])
      ),
    },
    integrity,
  });
  // What the document asks for as it is read: the files the page loads,
  // the build's own only once it has the address's cookie (an entered
  // open), or else from the bootstrap once it entered: a module asked for
  // without it would fail, and the document keep the failure.
  const kitOpening = kit.files.filter(({ preload }) => preload);
  const opening = document.entered
    ? [...kitOpening, ...app, ...entries]
    : kitOpening;
  const preloads = preloadLinks(opening);
  const page = scriptJson({
    artifact: document.artifact,
    entry: `${appDirectory}${manifest.app[manifest.entry] ?? ""}.js`,
    runtime: manifest.runtime,
    css: pageCss(manifest.packages, manifest.scope, manifest.css),
    // A preview's build alone takes an App's card picture's second port.
    preview: manifest.preview,
    host: document.host,
    entered: document.entered,
    ...(document.binding === undefined ? {} : { binding: document.binding }),
    mark: document.mark,
    ...(document.build === undefined ? {} : { build: document.build }),
    preload: document.entered ? [] : [...app, ...entries],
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
    ${preloads}
    <script type="application/json" id="page">${page}</script>
    <script>${bootstrap}</script>
  </head>
  <body></body>
</html>
`;
  logServed(manifest, opening.length, started);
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
