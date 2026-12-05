import {
  graphsOfModules,
  kitFileBrotli,
  kitFileCode,
  kitFiles,
  kitPreviewFiles,
  unbrotli,
} from "@grasp-os/compiler";
import {
  fromBase64Url,
  fromHex,
  sha256Hex,
  sha256HexOfBytes,
  toBase64,
  toBase64Url,
} from "@grasp-os/shared/encoding";
import { canonicalJson } from "@grasp-os/shared/json";
import type { Json } from "@grasp-os/shared/json";
import { log } from "@grasp-os/shared/log";
import {
  artifactSchema,
  pageErrors,
  pageFrameMessage,
  pictureMoment,
  pageFrameReady,
  pageKitPath,
  pageLanguageOf,
  pageModulePath,
  pageModuleTokenParameter,
  pageAccessTokenPattern,
  pageNestedDocuments,
  pageNestedInterfaces,
  pagePeerInterfaces,
} from "@grasp-os/shared/pages";
import { platformLimits } from "@grasp-os/shared/platform-limits";
import { sharedRun } from "@grasp-os/shared/shared-runs";
import type { SharedRun } from "@grasp-os/shared/shared-runs";
import { parse } from "es-module-lexer/js";
import { z } from "zod";

import { signInConfig } from "./auth/config.ts";
import { heldMark, isHeld } from "./build-cache.ts";
import type { Swept } from "./cleanup.ts";
import { derivedHmacKey } from "./derived-keys.ts";
import { allInOrder } from "./in-order.ts";
import { bundlesRevoked } from "./packages/approvals.ts";
import { pageFramePolicy } from "./security-headers.ts";

// The document an App's page runs in, and the only code it can run.
//
// The frontend frames `/page-frame?load=…&artifact=…` with
// `sandbox="allow-scripts"`, once core has handed it that build
// (pages-rpc.ts). It is served from its own address, with a policy of
// its own, because a `srcdoc` or `data:` frame inherits the policy of the
// page around it; only a document loaded over the network gets its own.
//
// That policy names every script the build may run, and nothing else:
// this document's own two inline scripts (the import map and the
// bootstrap below) by their hashes, the build's App modules by the
// directory core serves them from, `/page-modules/<scope>/`, where core
// serves exactly those bytes (with its imports of the App's other modules
// carrying the address's query, below), and the kit's by the directory
// core serves its files from, `/_kit/` (`kitFileResponse`). No
// `'unsafe-inline'`, no `data:` or `blob:` script, no eval. So no script
// comes from anywhere but the build or the kit, even when the build's own
// code lets it in: HTML an App's server sends that the page renders (an
// `onerror` attribute, a `<script>`), a module the page imports from a
// string (`import("data:…")`, or the address of another build's module),
// `eval` or `new Function`, a second import map. The build core leased,
// by its hash, is then what the frame's own realm runs.
//
// Two things run code put together as the page runs, beside it, for the
// packages that need them (security-headers.ts): a worker started from a
// `blob:` or `data:` address (where the browser gives a worker no shared
// storage, below), and WebAssembly. So a change to the App's server can
// change what those run, not only the data the page shows: the build's
// hash doesn't pin the code they run. What it costs is that audit
// property, not the boundary. Neither reaches the frame's realm, where
// its locks live, nor further than the page can (security-headers.ts
// says why), and App code nobody reviewed could already interpret
// anything it was sent.
//
// A source ending in `/` matches every path under it (CSP3), so the
// policy stays a few sources, a few hundred bytes, however many modules
// and kit files a build loads: naming each address made a header of 16 KB
// for a page with the data table, past what proxies and Node take, when
// the kit was a hundred modules a page, and would again for a page of a
// hundred icons, each a kit file of its own. The App's directory allows
// exactly what naming each module would, because it holds one build's
// code and nothing else, and never changes. The kit's allows any file of
// the kit's, which is no more: each is the platform's own code, public
// and the same for every App and organisation, which App code could
// write for itself as it can any code, and nothing an App or anyone's
// data puts there. How a looser `script-src` could be abused, and what
// closes each way:
//
// - Another App's build, another version's (an older one, say), or another
//   App's preview: each is its own scope, a hash of exactly its code (a
//   published build's artifact) or of its App (a preview's, which every
//   builder of the App shares, as they share its one draft), and
//   a module is served only with core's MAC over its scope, address and
//   bytes (`stagedMac`), so nothing is ever served under a directory but
//   what was staged for it. The same code is the same artifact, so a
//   scope never holds a second build's modules.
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
// - A package's files or a person's (an upload, an App's or a run's file):
//   served on paths of their own, never under `/page-modules/`.
// - A path that the browser matches as under a directory but core reads
//   as another (`%2e%2e/`, `..%2F`, an escaped `\`): the URL parser makes
//   `%2e%2e` a `..` and resolves it before the policy sees it, and core
//   answers every other path under `/page-modules/` that isn't exactly a
//   module's address with a 404 (`modulePath`), never another module,
//   and every other path under `/_kit/` that isn't exactly a file's
//   (`kitFileAddress`).
// - A redirect, which browsers match on the host alone: nothing under
//   `/page-modules/` or `/_kit/` redirects, a 404 or 403 included.
//
// Browsers match a policy's addresses on scheme, host and port too, so
// the policy names the deployment's own origin as people reach it
// (`SIGN_IN.origin`, behind the router), not the address core is called
// at.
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

// Who may load a build's frame and modules. No secret goes in a URL's
// path (OWASP): routers, proxies and traces log paths, and Workers can
// redact only the query string (`redact_query_string`, in core's and the
// router's wrangler.jsonc). The router's traces sit in Grasp's own
// account, so a token in a path there would let Grasp staff read a
// client's App code without an audit entry.
//
// A session can't carry it either. The frame is sandboxed without
// `allow-same-origin`, so its origin is opaque: every module request it
// makes is cross-site, and browsers send no cookie of the deployment's
// with it, SameSite=Lax or Strict. A `SameSite=None` cookie would need
// `Access-Control-Allow-Origin: null` with credentials, which lets any
// sandboxed document on the web read with the person's session, and
// browsers that block third-party cookies drop it anyway. A module
// request carries no header we set. So the credential stays in the URL,
// in its query alone, as signed URLs carry theirs: a token core made for
// exactly one scope of modules (`moduleAccess`), short-lived and bound to
// that scope and to modules (no other token of core's passes for it).
// The page gets the frame's token with the build
// (`PageBundle.frameToken`), the frame's document the modules'. A
// preview's page also gets its modules' token with each build of the
// draft pushed to it (`previewModuleToken`), the same token made for the
// same scope, through the same checks as its open (drafts-rpc.ts, one
// who may edit the App), and hands it to its frame over the frame's
// bridge, never in a path, to import that build under: a frame open past
// one token's life takes the build in place. A frame no build reaches
// keeps the token it opened with, and once that expires its modules are
// refused, as before. A hash
// alone, from an audit entry say, reads nothing. Only a person's call
// mints one, and Grasp staff's calls are audited (staff-audit.ts).
// Every answer on these paths sends no referrer, so no
// token leaves as a Referer; the content hash stays in the path, an
// immutable cache key and no secret.
//
// That holds because every page today is for signed-in people alone: a
// member, or a guest signed in with a code mailed to them. A page for
// anyone, signed in or not, would have
// browser code as public as any website's, so its scope would be served
// with no token and `public, immutable`, for a CDN to keep, while its data
// stays behind its server functions' own checks. The token check and the
// cache header below are the one place that decision would go.
//
// The kit's files are public that way already (`kitFileResponse`): the
// platform's code, the same for every App and organisation, holding
// nothing of either, so no token, and kept by any cache for a year under
// an address that is the hash of its bytes. Who may open which App, and
// every call of one, is decided as before; a file of the kit tells nobody
// anything.
//
// App modules are kept and served by scope: a build's own, for a
// published page (its artifact, the
// hash of exactly its code, so of one version of one App's page) or one
// version of a draft opened read-only; and an App's preview's
// (`previewFrame`), shared by every builder's frame of it that takes its
// draft's writes, and every write. A scope's token reads only that scope's
// modules: a module is kept under its scope with core's MAC over the
// scope, its address and its bytes, checked on serve
// (`pageModuleResponse`), so another scope's address, or bytes moved
// from one, reads nothing.
//
// An App's modules import each other by address relative to their own
// (@grasp-os/compiler's module-addresses.ts), and a relative import keeps
// the path but drops the query. So core serves each App module with its
// imports of the App's others carrying the query it was asked with
// (`withQuery`), as Vite's dev server adds its `?v=` to the imports of
// what it serves, with the same lexer. The kit's files import each other
// by name, which the import map resolves.

/** What the tokens' key is for: no other MAC of core's passes for one. */
const accessPurpose = "grasp-os page frame access";

const minute = 60 * 1000;
const hour = 60 * minute;

/** How long a frame's token holds: the page frames it at once. */
const frameAccessMs = 10 * minute;

/**
 * A windowed token (`windowedAccess`) holds until the end of the next
 * window, so every frame in one window names a file at the same address,
 * which the browser caches, and one open for a while can still load one
 * late: between one window and two. A preview's module tokens hold
 * at most an hour, and its page hands the frame a fresh one with each
 * build pushed to it (`previewModuleToken`); a published
 * build's at most six, which a person keeps
 * open through a stretch of a working day.
 */
const accessWindowsMs = { preview: 30 * minute, published: 3 * hour };

/**
 * The most a token for a preview's modules holds (`windowedAccessEnd`),
 * longer than one for its frame: how long a frame may still load a build
 * of the preview it was handed.
 */
export const previewAccessMs = 2 * accessWindowsMs.preview;

const encoder = new TextEncoder();

const accessMac = async (
  env: Env,
  subject: string,
  expires: number
): Promise<Uint8Array> => {
  const key = await derivedHmacKey(env, accessPurpose, ["sign", "verify"]);
  return new Uint8Array(
    await crypto.subtle.sign(
      "HMAC",
      key,
      encoder.encode(canonicalJson([subject, expires]))
    )
  );
};

/** A token for `subject` that holds until `expires` (ms since the epoch). */
const accessToken = async (
  env: Env,
  subject: string,
  expires: number
): Promise<string> =>
  `${expires}.${toBase64Url(await accessMac(env, subject, expires))}`;

/** A token for the frame of `artifact`, for the page to frame it with. */
export const frameAccess = async (
  env: Env,
  artifact: string,
  now = Date.now()
): Promise<string> =>
  await accessToken(env, `frame:${artifact}`, now + frameAccessMs);

/**
 * A token for the frame of `artifact`, the App's preview of its draft as
 * it is now, that takes the draft's updates (`previewScripts`): only core
 * hands one out, for that preview alone. A version of a draft or an App
 * opened read-only is framed with `frameAccess`, and takes none, whatever
 * else the same build was framed for.
 */
export const updatingFrameAccess = async (
  env: Env,
  artifact: string,
  now = Date.now()
): Promise<string> =>
  await accessToken(env, `frame-updates:${artifact}`, now + frameAccessMs);

/**
 * When a token `windowedAccess` makes at `now` expires: the end of the
 * next window of `windowMs`.
 */
export const windowedAccessEnd = (
  now: number,
  windowMs = accessWindowsMs.published
): number => (Math.floor(now / windowMs) + 2) * windowMs;

/**
 * A token for `subject` that holds until the end of the next window of
 * `windowMs` (`windowedAccessEnd`): the same for everything asked in one
 * window. The subject says what it is for (`modules:…`),
 * so one never passes for another.
 */
export const windowedAccess = async (
  env: Env,
  subject: string,
  now: number,
  windowMs = accessWindowsMs.published
): Promise<string> =>
  await accessToken(env, subject, windowedAccessEnd(now, windowMs));

/**
 * Where App `app`'s preview of its draft is staged, for a frame of
 * `artifact`, a build of the draft: the scope its modules are kept in,
 * and the artifact its frame is staged under. The App's, never a
 * viewer's: every builder previews the one draft, so each build is staged
 * once, whoever opens it first, and served to every builder from there
 * (`stageFrame`); only a builder is handed a token for it, at each open
 * (app-preview-rpc.ts). One that takes the draft's writes (`updates`)
 * keeps them in a scope shared by every such frame of it and every
 * write; one that doesn't, a version opened read-only, in one of its own
 * build alone, so its policy's directory holds nothing of the draft's
 * other writes. The build's own artifact is a hash of its code alone, the
 * same for every App with the same code: its frame here names the App.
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

/**
 * A token for the modules of `scope`, in their address's query: for a
 * frame of the App's preview (`preview`) or of a published build, which
 * hold for different lengths (`accessWindowsMs`).
 */
const moduleAccess = async (
  env: Env,
  scope: string,
  { now, preview }: { now: number; preview: boolean }
): Promise<string> =>
  await windowedAccess(
    env,
    `modules:${scope}`,
    now,
    preview ? accessWindowsMs.preview : accessWindowsMs.published
  );

/** The query of an address with `token` (`pageModuleTokenParameter`): never its path (see above). */
export const accessQuery = (token: string): string =>
  `?${new URLSearchParams({ [pageModuleTokenParameter]: token }).toString()}`;

/**
 * A token for the modules of App `app`'s preview that takes its draft's
 * updates (`previewFrame`), as its frame's document names them with:
 * handed with each build its page is entitled to (drafts-rpc.ts),
 * so a frame open past one token's life imports the next update under a
 * fresh one, in place, rather than start afresh. The same for every ask
 * in one window (`windowedAccess`), so the frame's module addresses
 * change only as a window turns.
 */
export const previewModuleToken = async (
  env: Env,
  app: string
): Promise<string> => {
  const { scope } = await previewFrame(app, "", { updates: true });
  return await moduleAccess(env, scope, { now: Date.now(), preview: true });
};

/**
 * When `token` expires (ms since the epoch), if it is core's for
 * `subject` and hasn't expired; undefined otherwise.
 */
const frameAccessExpires = async (
  env: Env,
  subject: string,
  token: string | null
): Promise<number | undefined> => {
  const groups = pageAccessTokenPattern.exec(token ?? "")?.groups;
  const expires = Number(groups?.expires);
  if (groups?.mac === undefined || !(expires > Date.now())) {
    return undefined;
  }
  let mac: Uint8Array<ArrayBuffer>;
  try {
    mac = fromBase64Url(groups.mac);
  } catch {
    return undefined;
  }
  const key = await derivedHmacKey(env, accessPurpose, ["sign", "verify"]);
  const valid = await crypto.subtle.verify(
    "HMAC",
    key,
    mac,
    encoder.encode(canonicalJson([subject, expires]))
  );
  return valid ? expires : undefined;
};

/** Whether `token` is core's for `subject`, and hasn't expired. */
const hasFrameAccess = async (
  env: Env,
  subject: string,
  token: string | null
): Promise<boolean> =>
  (await frameAccessExpires(env, subject, token)) !== undefined;

// What a frame runs is checked again each time core serves it, not only
// as core opened the build. In between, the build sits in R2
// (`stageFrame`), and the tokens say which build and which modules may be
// asked for, not what bytes R2 hands back: anyone who can write the
// bucket without core's secret could otherwise swap a module or a
// manifest, and the frame would run it with the App's data. So:
//
// - A module is served only with core's MAC over its scope, its address
//   and its bytes (`stagedMac`): it can't be changed, or moved to another
//   address or scope, without core's secret.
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
// later (`previewScripts`): an import map can't change once modules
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
    /** A frame of the App's preview, whose policy takes its updates (`previewScripts`). */
    preview: z.boolean(),
  })
  .refine(
    ({ entry, kit, lazyKit, app, integrity }) =>
      Object.hasOwn(app, entry) &&
      Object.values(app).every((hash) => Object.hasOwn(integrity, hash)) &&
      lazyKit.every((file) => Object.values(kit).includes(file))
  );

type FrameManifest = z.infer<typeof frameManifestSchema>;

/** What a manifest's "staged in full" mark is for (`stageFrame`), as `manifestPurpose`. */
const stagedPurpose = "grasp-os page frame staged";

/** What the manifests' MAC key is for: no other MAC of core's passes for one. */
const manifestPurpose = "grasp-os page frame manifest";

/** What the staged modules' MAC key is for, as `manifestPurpose`. */
const modulePurpose = "grasp-os page module";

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

/** Whether `mac` is core's under `purpose` over `subject`. */
const isStagedMac = async (
  env: Env,
  purpose: string,
  subject: Json,
  mac: string | undefined
): Promise<boolean> => {
  if (mac === undefined) {
    return false;
  }
  let bytes: Uint8Array<ArrayBuffer>;
  try {
    bytes = fromBase64Url(mac);
  } catch {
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

/** What a staged module's MAC covers: where it is kept, and its bytes. */
const moduleSubject = async (
  scope: string,
  hash: string,
  bytes: Uint8Array
): Promise<Json> => [scope, hash, await sha256HexOfBytes(bytes)];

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
 * (`kitFileResponse`). What is left under an older key goes with the
 * sweep (`sweepPageFrames`), which reads the whole prefix.
 */
const frameManifestFormat = 5;

export const frameKey = (artifact: string): string =>
  `${framesPrefix}${artifact}.v${frameManifestFormat}.json`;

const moduleKey = (scope: string, hash: string): string =>
  `${modulesPrefix}${scope}/${hash}.js`;

/**
 * `/page-modules/<scope>/<hash>.js?token=<token>`: one module, as a
 * frame imports it. A preview's frame may put a number of its own before
 * the hash (`/<visit>/<hash>.js`): the same module, at an address the
 * frame hasn't evaluated yet, so it evaluates it afresh (@grasp-os/runtime's
 * preview-updates.ts); the modules it imports, relative to it, are then
 * evaluated afresh too. One asked without a token is a module all the
 * same, refused as one.
 */
const modulePath = new RegExp(
  `^${pageModulePath}/(?<scope>[0-9a-f]{64})/(?:\\d{1,9}/)?(?<hash>[0-9a-f]{64})\\.js$`,
  "u"
);

/** An import of another of the App's modules, as the compiler writes it. */
const appModuleSpecifier = /^\.\/[0-9a-f]{64}\.js$/u;

/** Reads a module's bytes as they are, a byte order mark included. */
const moduleDecoder = new TextDecoder("utf-8", {
  fatal: false,
  ignoreBOM: true,
});

/**
 * `bytes`, an App module, with each import of the App's other modules
 * (`./<address>.js`, static, re-exported or `import()`) carrying `query`:
 * resolved relative to the module, an import keeps its path but drops
 * the query, and the token in it is what lets the import in. Found with
 * the lexer that wrote them (@grasp-os/compiler's module-addresses.ts),
 * so a string that merely spells an address is left as it is. A module
 * that imports none of them is its bytes exactly.
 */
const withQuery = (bytes: Uint8Array, query: string): Uint8Array => {
  const code = moduleDecoder.decode(bytes);
  const [imports] = parse(code);
  const sites = imports.flatMap(({ specifier, start, end, type }) =>
    typeof specifier === "string" && appModuleSpecifier.test(specifier)
      ? [{ specifier, start, end, type }]
      : []
  );
  if (sites.length === 0) {
    return bytes;
  }
  let text = "";
  let at = 0;
  for (const { specifier, start, end, type } of sites) {
    const addressed = `${specifier}${query}`;
    text += code.slice(at, start);
    // An `import()`'s span is its argument, quotes and all.
    text += type === "dynamic" ? JSON.stringify(addressed) : addressed;
    at = end;
  }
  return encoder.encode(text + code.slice(at));
};

/** One module to stage: where it is kept, and its bytes. */
interface StagedModule {
  scope: string;
  hash: string;
  bytes: Uint8Array;
}

/**
 * Puts `body` at `key` with `mac`, core's MAC over it, unless it is kept
 * there already: under that very MAC (one made with a key since rotated
 * is put anew, or it would be refused as corrupt on every serve), and,
 * `held`, marked so (`heldMark`), or else recently enough that the sweep
 * won't take it soon. Two stagings at once both write the same bytes.
 */
const keep = async (
  env: Env,
  key: string,
  body: Uint8Array | string,
  { mac, held, now }: { mac: string; held: boolean; now: Date }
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
    customMetadata: held ? { mac, held: heldMark } : { mac },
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
 * Deletes the manifests of the builds of App `app`'s preview of
 * `artifacts`, and `modules`, by address, from its preview's scope, and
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
    modules.map((address) => moduleKey(scope, address)),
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
    modules.map(async ({ scope, hash, bytes }) => {
      const mac = await stagedMac(
        env,
        modulePurpose,
        await moduleSubject(scope, hash, bytes)
      );
      await keep(env, moduleKey(scope, hash), bytes, { mac, held, now });
    })
  );
};

/** The App's modules of `code`, kept under `scope` at their addresses. */
export const appModules = (
  { modules, addresses }: Pick<FrameCode, "modules" | "addresses">,
  scope: string
): StagedModule[] =>
  Object.entries(modules).map(([name, code]) => ({
    scope,
    hash: addresses[name] ?? "",
    bytes: encoder.encode(code),
  }));

/**
 * The Subresource Integrity of each App module of `manifest`, by its
 * address, as core serves it under `query` (`withQuery`), or null when
 * one isn't kept as core staged it: the bytes in R2 are checked against
 * the sha384 the manifest names (under core's MAC), so the import map
 * never vouches for bytes core didn't stage. One that differs goes,
 * so the next open stages it again.
 */
const servedIntegrity = async (
  env: Env,
  { scope, app, integrity }: Pick<FrameManifest, "scope" | "app" | "integrity">,
  query: string
): Promise<Record<string, string> | null> => {
  const found = await Promise.all(
    [...new Set(Object.values(app))].map(async (hash) => {
      const key = moduleKey(scope, hash);
      const module = await env.FILES.get(key);
      if (module === null) {
        return null;
      }
      if (module.size > frameObjectMaxBytes) {
        await module.body.cancel();
      } else {
        const bytes = new Uint8Array(await module.arrayBuffer());
        const stored = await moduleIntegrity(bytes);
        if (stored === integrity[hash]) {
          // One that imports none of the App's others is served as it is
          // stored (`withQuery`), so its integrity is the one just checked.
          const served = withQuery(bytes, query);
          return [
            hash,
            served === bytes ? stored : await moduleIntegrity(served),
          ] as const;
        }
      }
      log.error("page_frame.module_corrupt", { hash });
      await env.FILES.delete(key);
      return null;
    })
  );
  return found.includes(null)
    ? null
    : Object.fromEntries(found.filter((entry) => entry !== null));
};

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
  // A frame's origin is opaque, so its imports are cross-origin.
  "access-control-allow-origin": "*",
  "cache-control": `public, max-age=${kitFileMaxAge}, immutable`,
  vary: "accept-encoding",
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
 * dispatch namespace answers its static files `max-age=0` (entry.ts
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
 * Stages all of a build's App modules and its manifest (`stageFrame`), the
 * manifest last; each marked held in an App's preview's scope (`heldMark`).
 */
const stageAll = async (
  env: Env,
  artifact: string,
  code: SealedCode,
  {
    preview = false,
    scope = artifact,
    now,
    vouch,
  }: { preview?: boolean; scope?: string; now: Date; vouch: string }
): Promise<void> => {
  const held = scope !== artifact;
  const app = appModules(code, scope);
  await stageModules(env, app, { now, held });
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
    preview,
  };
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
      ...(held ? { held: heldMark } : {}),
    },
  });
};

/**
 * Whether the build of `artifact` is staged, in full, under core's key now:
 * `held` (one in an App's preview's scope), marked so whatever its age,
 * as the sweep never takes it (`heldMark`); otherwise recently enough
 * (`frameVouchMs`) that nothing of it is near the sweep's limit. One
 * `head` and one MAC, nothing hashed. What its frame's document serves is
 * checked as it serves it all the same (`pageFrameResponse`).
 */
export const frameStaged = async (
  env: Env,
  artifact: string,
  { held = false, now = new Date() }: { held?: boolean; now?: Date } = {}
): Promise<boolean> => {
  const vouch = await stagedMac(env, stagedPurpose, artifact);
  const kept = await env.FILES.head(frameKey(artifact));
  return (
    kept !== null &&
    kept.customMetadata?.staged === vouch &&
    (held
      ? isHeld(kept)
      : now.getTime() - kept.uploaded.getTime() < frameVouchMs)
  );
};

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
  options: { preview?: boolean; scope?: string; now?: Date }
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
 * (`keep`), and the build's manifest
 * under its artifact, with core's MAC (checked on serve, as above). The
 * modules go first, so a manifest is never there without them; the sweep
 * may still take one (it can't delete only if unchanged), and a module or
 * manifest not as core staged it is deleted as it is served, which the
 * frame's document notices: it deletes the manifest, so the next open
 * stages the build again. One staged under a key since rotated is staged
 * again in full. Opens of one build at once in this isolate share one
 * staging (`sharedRun`); in two isolates both write the same bytes. A
 * chat's preview's build is staged as one (`preview`), which only its
 * policy says. The kit's files it names are archived at every open
 * (`archiveKitFiles`), staged already or not, before its manifest is
 * staged: one gone since is put again, or the open fails.
 */
export const stageFrame = async (
  env: Env,
  artifact: string,
  code: FrameCode,
  options: { preview?: boolean; scope?: string; now?: Date } = {}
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

/**
 * Deletes those of `objects` (a listing) last staged more than
 * `frameKeepMs` before `now`, each read again just before: one staged
 * again since the listing is kept, and none marked held (`heldMark`). R2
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
  const listedOld = objects.filter(({ uploaded }) => isOld(uploaded));
  const stillOld = await Promise.all(
    listedOld.map(async ({ key }) => {
      const head = await env.FILES.head(key);
      return head !== null && isOld(head.uploaded) && !isHeld(head)
        ? [key]
        : [];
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

/**
 * What core answers for a frame or module it won't serve. A miss is
 * cheap to ask again, but not every time: a minute, unless it is one the
 * next open repairs.
 */
const refused = (
  status: 403 | 404,
  cache = status === 404 ? "public, max-age=60" : "no-store"
): Response =>
  new Response(status === 404 ? "Not found" : "Not allowed", {
    status,
    headers: {
      "content-security-policy": pageFramePolicy(),
      "cache-control": cache,
      // Its address may carry a token.
      "referrer-policy": "no-referrer",
    },
  });

/**
 * Deletes the module at `key`, in `scope`, not as core staged it, and the
 * manifest of the build whose scope is its artifact (a published one's),
 * so the next open of that build stages it in full again rather than
 * take its manifest for its modules (`stageFrame`). A build staged in a
 * scope of another's (a preview's) is staged again once its frame's
 * document finds the module missing (`servedIntegrity`).
 */
const dropCorrupt = async (
  env: Env,
  scope: string,
  key: string
): Promise<void> => {
  await env.FILES.delete([key, frameKey(scope)]);
};

/**
 * A module, as a frame imports it, or null when the path isn't one: only
 * with a token core made for its scope that hasn't expired, and only
 * bytes core's MAC says it kept there.
 */
export const pageModuleResponse = async (
  env: Env,
  url: URL
): Promise<Response | null> => {
  const { scope, hash } = modulePath.exec(url.pathname)?.groups ?? {};
  if (scope === undefined || hash === undefined) {
    // Under the modules' path but no module's address (one with a token
    // in its path, say): nothing, rather than the frontend's page.
    return url.pathname.startsWith(`${pageModulePath}/`)
      ? refused(404, "no-store")
      : null;
  }
  const token = url.searchParams.get(pageModuleTokenParameter);
  const expires = await frameAccessExpires(env, `modules:${scope}`, token);
  if (expires === undefined) {
    return refused(403);
  }
  const key = moduleKey(scope, hash);
  const module = await env.FILES.get(key);
  if (module === null) {
    // Its address may carry a token: no cache keeps the miss.
    return refused(404, "no-store");
  }
  if (module.size > frameObjectMaxBytes) {
    // Larger than core stages: not read.
    await module.body.cancel();
    log.error("page_frame.module_corrupt", { hash, bytes: module.size });
    await dropCorrupt(env, scope, key);
    return refused(404, "no-store");
  }
  const bytes = new Uint8Array(await module.arrayBuffer());
  if (
    !(await isStagedMac(
      env,
      modulePurpose,
      await moduleSubject(scope, hash, bytes),
      module.customMetadata?.mac
    ))
  ) {
    // Not what core staged here: never served. Gone, and the build's
    // manifest with it, so the next open stages the build again;
    // meanwhile a miss nothing caches.
    log.error("page_frame.module_corrupt", { hash });
    await dropCorrupt(env, scope, key);
    return refused(404, "no-store");
  }
  // Its address is its content, kept for exactly as long as its token
  // holds, never past it: by now (its bytes read since the token was
  // checked) less than a second may be left, and then nothing keeps it.
  const holds = Math.floor((expires - Date.now()) / 1000);
  return new Response(withQuery(bytes, accessQuery(token ?? "")), {
    headers: {
      "content-type": "text/javascript; charset=utf-8",
      // The frame's origin is opaque, so its module requests are
      // cross-origin, without cookies: the token in the address is what
      // lets it in.
      "access-control-allow-origin": "*",
      // In the browser's cache alone, never a shared one.
      "cache-control":
        holds > 0 ? `private, max-age=${holds}, immutable` : "no-store",
      // A module's imports send its address, token and all, as their
      // Referer unless it says otherwise: a module's fetches take the
      // referrer policy of the module that imports (HTML).
      "referrer-policy": "no-referrer",
    },
  });
};

// The bootstrap also tells the page each time the person acts in this
// frame (a click, a tap, a key), over a port of its own: the page counts a
// page's navigation as the person's only on such an act
// (page-host.ts), never on activation the frame may have focused itself
// into. The page's code shares this realm, so what reports runs before
// any of it, and keeps what it needs where that code never reaches:
// - the port, and the intrinsics it reports and listens with, are taken
//   as this script starts, before any module loads, and held in its
//   closure only, never on a global or a prototype; patching
//   `MessagePort.prototype` or `EventTarget.prototype` later changes
//   nothing here;
// - its listeners are the window's first, in the capture phase, so no
//   listener of the page's runs before them or stops them;
// - it reports only an event the browser made (`isTrusted`, each event's
//   own property that no script can redefine), never one a script
//   dispatched;
// - one gesture is one act: a pointer's press (never its release, nor the
//   mouse and touch events the same gesture fires too) and a key's first
//   press (never its repeats while held, read with the getter taken at
//   start), so a page can't turn one click or one held key into many
//   navigations;
// - the report carries nothing: what counts is that it came over this
//   port, which only this script holds. The page's ports and the page's
//   window are its own to post on, and the page reads no act from them.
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
// - Script addresses pass only from `blob:` and `data:`: what a worker
//   starts from, as an opaque origin starts one from no other address.
//   And only once workers are allowed: before any of the page's code
//   runs, this script starts two workers of its own, one from `data:`
//   (an opaque origin of its own) and one from `blob:` (the frame's, as
//   a page's `blob:` workers have), each of which reads `caches`,
//   touching no storage, and answers whether that was refused. WebKit
//   gives every sandboxed frame's workers one Cache Storage, shared by
//   every App's frame and kept on disk (security-headers.ts), so a
//   worker there could hand another App what it read: there they answer
//   that it wasn't, and the page starts no worker. Workers start only if
//   both were refused. The page's code starts only after both answers
//   (`start`) and never holds a probe or what it said; a probe that
//   can't start leaves workers off. One the browser drops without an
//   error leaves the page unstarted: the page stops waiting after its
//   stage's time, and the person is told the page didn't start
//   (`StageTimeoutError`, the frontend's frame-stages.ts). Every other
//   store a worker reaches (IndexedDB,
//   the origin private file system, Web Locks, BroadcastChannel, a
//   SharedWorker) is refused to an opaque origin, or kept to one
//   document, in every engine we test (measured with profiles on disk,
//   December 2026). For a script element, `script-src` refuses both
//   addresses still. The policy makes no script from a string, so
//   `eval`, `new Function` and a timer's string are refused by Trusted
//   Types as well as by `script-src`. A worker has no such policy, as it
//   has none of this script: there the frame's policy alone decides,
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
//   a package's "save as file" fails quietly, as downloads always did
//   here (no `allow-downloads`). A link to a part of this document still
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
const lock = (target, name, descriptor) => {
  if (Object.getOwnPropertyDescriptor(target, name)?.configurable !== false) {
    Object.defineProperty(target, name, { __proto__: null, ...descriptor, enumerable: false, configurable: false });
  }
};
for (const name of ${JSON.stringify(pagePeerInterfaces)}) {
  lock(window, name, { value: undefined, writable: false });
}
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
// Workers start only once this script's own probe found they have no
// Cache Storage (\`workersChecked\`, below); \`probing\` lets that probe start.
let workers = false;
let probing = false;
if (enforced) {
  trustedTypes.createPolicy("default", {
    __proto__: null,
    createHTML: (text) => (markupAllowed(text) ? text : null),
    createScriptURL: (address) =>
      (workers || probing) && (apply(startsWith, address, ["blob:"]) || apply(startsWith, address, ["data:"]))
        ? address
        : null,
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
const define = Object.defineProperty;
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
// Whether workers may start (see above): two workers of this script's
// own, one from \`data:\` (an origin of its own) and one from \`blob:\` (the
// frame's), each say whether reading \`caches\` there is refused, touching
// no storage. Workers start only if both say so. The page's code starts
// only once both have answered (\`start\`), and never holds either; one
// that can't start leaves workers off.
const dataOf = Object.getOwnPropertyDescriptor(MessageEvent.prototype, "data").get;
const terminate = Worker.prototype.terminate;
const probeCode = 'let s;try{s=typeof caches==="undefined"}catch{s=true}postMessage(s?0:1)';
const refusedIn = (address) =>
  new Promise((resolve) => {
    let probe;
    probing = true;
    try {
      probe = new Worker(address);
    } catch {
      resolve(false);
      return;
    } finally {
      probing = false;
    }
    apply(listen, probe, ["message", (event) => {
      apply(terminate, probe, []);
      resolve(apply(dataOf, event, []) === 0);
    }]);
    apply(listen, probe, ["error", () => resolve(false)]);
  });
const workersChecked = enforced
  ? Promise.all([
      refusedIn("data:text/javascript," + encodeURIComponent(probeCode)),
      refusedIn(URL.createObjectURL(new Blob([probeCode], { type: "text/javascript" }))),
    ]).then(([fromData, fromBlob]) => {
      workers = fromData && fromBlob;
    })
  : Promise.resolve();
const post = MessagePort.prototype.postMessage;
const repeatOf = Object.getOwnPropertyDescriptor(KeyboardEvent.prototype, "repeat").get;
const load = new URLSearchParams(location.search).get("load");
const bundle = JSON.parse(document.getElementById("page").textContent);
const reportActs = (port) => {
  const pressed = (event) => {
    if (event.isTrusted === true) {
      apply(post, port, [null]);
    }
  };
  const keyed = (event) => {
    if (event.isTrusted === true && apply(repeatOf, event, []) !== true) {
      apply(post, port, [null]);
    }
  };
  apply(listen, window, ["pointerdown", pressed, true]);
  apply(listen, window, ["keydown", keyed, true]);
};
// A card picture's frame (a preview build with five ports) stands its clock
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
  const { data, ports } = event;
  const pictured = ports.length === 5 && bundle.preview === true;
  if (
    event.source !== parent ||
    data?.type !== "${pageFrameMessage}" ||
    data.load !== load ||
    data.artifact !== bundle.artifact ||
    (ports.length !== 4 && !pictured)
  ) {
    return;
  }
  apply(unlisten, window, ["message", start]);
  if (pictured) {
    standStill();
  }
  reportActs(ports[3]);
  const style = document.createElement("style");
  style.textContent = bundle.css;
  document.head.append(style);
  workersChecked.then(() => import(bundle.runtime)).then((runtime) =>
    runtime.runPage(
      ports[0],
      bundle.entry,
      { load, artifact: bundle.artifact, generation: data.generation },
      ports[1],
      ports[2],
      ...(pictured ? [ports[4]] : [])
    )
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
const stopNow = Event.prototype.stopImmediatePropagation;
const page = parent;
const own = window;
apply(listen, window, ["message", (event) => {
  const source = apply(sourceOf, event, []);
  if (source !== page && source !== own) {
    apply(stopNow, event, []);
  }
}, true]);
if (enforced) {
  apply(listen, window, ["message", start]);
}
parent.postMessage({ type: "${pageFrameReady}", load, supported: enforced }, "*");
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
// MAC) and framed with a token core made for taking updates
// (`updatingFrameAccess`, the draft as it is now alone) is served with a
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
//   revoked since: the directory is its own preview's scope, under a
//   token for that scope alone, and core serves a module there only with
//   its MAC over that scope (`pageModuleResponse`), which only staging
//   the preview's own draft puts there (chats-rpc.ts, which refuses
//   anyone who doesn't build the App).
// - The frame runs other bytes than core built: core checks its MAC over
//   the bytes as it serves them.
// - Draft code loads a module of its own: it already runs unreviewed
//   draft code there, with fixture data, no resources, no network
//   (`connect-src 'none'`) and an opaque origin; the directory adds only
//   modules of the same draft. Still no `data:`, no `blob:`, no eval and
//   no inline script but the document's own.

/** A CSP hash source for an inline script with exactly `text`. */
const hashSource = async (text: string): Promise<string> => {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text))
  );
  return `'sha256-${btoa(String.fromCodePoint(...digest))}'`;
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
  if (stored === null) {
    return undefined;
  }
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
 * The kit files the published build of `artifact` loads, when it is
 * staged in full and recently (`frameStaged`), its manifest core's
 * (`storedManifest`, which deletes one that isn't, so it is staged again)
 * and of a published build in a scope of its own; undefined otherwise.
 */
const stagedKitFiles = async (
  env: Env,
  artifact: string,
  now: Date
): Promise<string[] | undefined> => {
  if (!(await frameStaged(env, artifact, { now }))) {
    return undefined;
  }
  const manifest = await storedManifest(env, frameKey(artifact), artifact);
  if (
    manifest === null ||
    manifest === undefined ||
    manifest.preview ||
    manifest.scope !== artifact
  ) {
    return undefined;
  }
  return [...new Set(Object.values(manifest.kit))];
};

/**
 * Keeps the published build of `artifact` where its frame loads it, as
 * `stageFrame` does, from what its release sealed (app-releases.ts
 * `sealedPages`). A build staged already (`stagedKitFiles`) reads none of
 * its code: each kit file it loads that isn't archived is put back from
 * the release's artifact of it (`kitFile`, `archiveKitFiles`). Otherwise
 * (its first open, or its frame expired, swept or dropped as not what
 * core staged) its code is read (`read`), hashed and parsed, and staged,
 * once for every open of it at once in this isolate (`stageBuild`), so
 * its pages are read once; what is refused is refused to each.
 */
export const stageSealedFrame = async (
  env: Env,
  artifact: string,
  sealed: {
    read: () => Promise<SealedCode>;
    kitFile: (file: string) => Promise<ArrayBuffer | Uint8Array>;
  }
): Promise<void> => {
  const now = new Date();
  const staged = await stagedKitFiles(env, artifact, now);
  if (staged !== undefined) {
    await archiveKitFiles(env, { files: staged, bytesOf: sealed.kitFile });
    return;
  }
  await stageBuild(
    env,
    artifact,
    async () => {
      const code = await sealed.read();
      const files = [...new Set(Object.values(code.kit))];
      return { code, kit: { files, bytesOf: sealed.kitFile } };
    },
    { now }
  );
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

/**
 * The frame's document for the build its address names, under a policy
 * that runs that build's modules and nothing else; core sets its other
 * headers with everyone else's. Only with a token core made for that
 * build that hasn't expired (`frameAccess`); a build core never staged
 * (no manifest) gets a document that runs nothing. The kit's files come
 * in its import map, by the flat names of the modules they hold, and the
 * page's module by its address, with a token for its scope in its query.
 * Its policy names the App's directory and the kit's.
 */
export const pageFrameResponse = async (
  env: Env,
  url: URL
): Promise<Response> => {
  const started = Date.now();
  const artifact = artifactSchema.safeParse(url.searchParams.get("artifact"));
  if (!artifact.success) {
    return refused(404);
  }
  const token = url.searchParams.get("token");
  // Framed to take a draft's updates (`updatingFrameAccess`), or as it is.
  const updating = await hasFrameAccess(
    env,
    `frame-updates:${artifact.data}`,
    token
  );
  if (
    !updating &&
    !(await hasFrameAccess(env, `frame:${artifact.data}`, token))
  ) {
    return refused(403);
  }
  const key = frameKey(artifact.data);
  const manifest = await storedManifest(env, key, artifact.data);
  if (manifest === undefined) {
    return refused(404);
  }
  if (manifest === null) {
    // Not a manifest core staged for this build: it runs nothing.
    return refused(404, "no-store");
  }
  if (manifest.scope !== artifact.data && !(manifest.preview && updating)) {
    // Its modules sit in a scope shared with other builds (a preview's,
    // every write of its draft): a policy naming that directory would run
    // them too, so only a frame taking the draft's updates is served it.
    return refused(403);
  }
  // A build that bundles approved packages revoked as malware since runs
  // nothing, and isn't served.
  if (await bundlesRevoked(env, graphsOfModules(Object.keys(manifest.app)))) {
    return refused(403);
  }
  const origin = signInConfig(env)?.origin ?? url.origin;
  const access = { now: Date.now(), preview: manifest.preview };
  const appQuery = accessQuery(await moduleAccess(env, manifest.scope, access));
  const appIntegrity = await servedIntegrity(env, manifest, appQuery);
  if (appIntegrity === null) {
    // A module the sweep took from under it, or one not as core staged
    // it: the manifest goes too, so the page's next open stages the whole
    // build again.
    await env.FILES.delete(key);
    return refused(404, "no-store");
  }
  const kit = kitOf(origin, manifest);
  const appDirectory = `${origin}${pageModulePath}/${manifest.scope}/`;
  // Each address with its token in the query, as the browser asks for it.
  const app = Object.values(manifest.app).map((hash) => ({
    address: `${appDirectory}${hash}.js${appQuery}`,
    integrity: appIntegrity[hash] ?? "",
  }));
  // Keyed by the address a module resolves to, as the browser matches it:
  // the App's modules import each other relative to their own, under the
  // query core serves them with.
  const integrity: Record<string, string> = Object.fromEntries(
    [...kit.files, ...app].map(({ address, integrity: hash }) => [
      address,
      hash,
    ])
  );
  const importMap = scriptJson({ imports: kit.imports, integrity });
  // What the document asks for as it is read: the files the page loads.
  const opening = [...kit.files.filter(({ preload }) => preload), ...app];
  const preloads = preloadLinks(opening);
  const page = scriptJson({
    artifact: artifact.data,
    entry: `${appDirectory}${manifest.app[manifest.entry] ?? ""}.js${appQuery}`,
    runtime: manifest.runtime,
    css: manifest.css,
    // A preview's build alone takes an App's card picture's fifth port.
    preview: manifest.preview,
  });
  // The document's own inline scripts by hash, the App's modules by the
  // directory that holds them and nothing else, and the kit's files by
  // theirs (see the top).
  const inline = [await hashSource(bootstrap), await hashSource(importMap)];
  const directories = [...kit.scripts, appDirectory];
  // The page's language, one it speaks or English: never text of the
  // page's own in the document.
  const language = pageLanguageOf(url.searchParams.get("lang"));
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
      "content-security-policy": pageFramePolicy(inline, directories),
      // Its address carries its token, and so does every module's it
      // loads: neither leaves as a Referer.
      "referrer-policy": "no-referrer",
      // Never kept, not even to revalidate: its import map carries App
      // module tokens minted for this open, and each open checks the build
      // and its bytes again (`servedIntegrity`). A frame is framed once, with
      // a token that holds minutes, so nothing would be saved by keeping it.
      "cache-control": "no-store",
      // No name a page writes is looked up ahead of time: a lookup is a
      // packet to whoever answers for that name.
      "x-dns-prefetch-control": "off",
    },
  });
};
