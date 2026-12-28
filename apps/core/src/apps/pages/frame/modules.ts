import { appIdSchema } from "@grasp-os/shared/ids";
import { log } from "@grasp-os/shared/log";
import {
  isPackageAssetType,
  packageFileTypes,
} from "@grasp-os/shared/packages";
import type {
  PackageAssetType,
  PackageFileType,
} from "@grasp-os/shared/packages";
import { pageModulePath } from "@grasp-os/shared/pages";
import { jsonOf } from "@grasp-os/shared/request-body";
import { z } from "zod";

import {
  inertAppPolicy,
  inertSvgPolicy,
} from "../../../http/security-headers.ts";
import { hasSha256, packageFileKey } from "../../../packages/files.ts";
import { appPreview } from "../../../platform/durable-objects.ts";
import type {
  FileStatus,
  ServedFrom,
} from "../../versions/release-in-force.ts";
import { artifactKey, generationsOf } from "../../versions/sealed-artifacts.ts";
import {
  sealedPagesPath,
  sealedAssetPaths,
  frameObjectMaxBytes,
} from "./builds.ts";
import {
  modulePurpose,
  packagePurpose,
  packageAssetPurpose,
  releasedModulePurpose,
  releasedModuleSubject,
  isValidMac,
  moduleSubject,
  packageSubject,
  packageAssetSubject,
} from "./macs.ts";
import type { ModuleOwner } from "./macs.ts";
import { refused, harmfulPackage } from "./refusals.ts";
import {
  previewScope,
  frameKey,
  moduleKey,
  packageAssetKey,
} from "./staged.ts";

// Serves a frame its build's App modules and its packages' files. What each
// may be is in document.ts's threat model, what core signs in macs.ts.
//
// Who may load a build's modules: a person whose frame core opened, on the
// App's own address, by the cookie its one-time code was turned into
// (address-route.ts), checked against their Grasp session on every request.
// The App's address is its own origin, so the cookie is the App's alone,
// and no secret goes in an address: routers, proxies and traces log
// paths. A module's address is its content's hash, an immutable cache
// key and no secret.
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
  if (scope === (await previewScope(app))) {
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
 * generation of the release's artifact holding it (`sealed_artifacts`, 32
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
