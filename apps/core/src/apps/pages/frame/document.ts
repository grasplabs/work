import { fromHex, toBase64 } from "@grasp-os/shared/encoding";
import { isExpectedError } from "@grasp-os/shared/errors";
import { log } from "@grasp-os/shared/log";
import {
  pageErrors,
  pageKitPath,
  pageLanguageOf,
  pageModulePath,
} from "@grasp-os/shared/pages";

import bootstrap from "#frame-bootstrap";

import { pageFramePolicy } from "../../../http/security-headers.ts";
import { bundlesRevoked } from "../../versions/release-in-force.ts";
import type { SealedPages, ReleasedGeneration } from "./builds.ts";
import { archiveKitFiles } from "./kit-files.ts";
import {
  releasedModulePurpose,
  releasedModuleSubject,
  signMac,
} from "./macs.ts";
import type { ReleasedModule } from "./macs.ts";
import {
  packageFileName,
  namedPackageFiles,
  pageCss,
} from "./package-files.ts";
import type { NamedPackageFiles } from "./package-files.ts";
import { refused, harmfulPackage } from "./refusals.ts";
import { sharesAnAddress, frameKey, storedManifest } from "./staged.ts";
import type { FrameManifest } from "./staged.ts";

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
// bootstrap, apps/core/frame/bootstrap.ts) by their hashes, the build's App
// modules by the directory core serves them from on the App's address,
// `/_app/<scope>/`, where core serves exactly the bytes it staged for that
// App's preview, or that the App's release sealed, and the kit's by the
// directory core serves its files from, `/_kit/` (`kitFileResponse`). No
// `'unsafe-inline'`, no `data:` or `blob:` script, no eval. So no script
// comes from anywhere but the build or the kit, even when the build's own
// code lets it in: HTML an App's server sends that the page renders (an
// `onerror` attribute, a `<script>`), a module the page imports from a string
// (`import("data:…")`, or the address of another build's module), `eval` or
// `new Function`, a second import map. The build core opened, by its hash, is
// then what the frame's own realm runs.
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

const encoder = new TextEncoder();

// The script that starts the page, before any code of the page's runs:
// apps/core/frame/bootstrap.ts, which core's build bundles into one function
// (build-frame-bootstrap.ts). It says there how it keeps the page from
// making a document of its own, following a link or reaching WebRTC,
// how it tells the page the person's acts, and which files a page saves
// itself. The document holds it inline, by its hash in the policy, and
// what core says of the document as JSON beside it (`#page`), which it
// reads once and takes out.

/**
 * A file's Subresource Integrity, by the SHA-256 of its bytes: a package
 * file's, a published build's module's, or a kit file's (whose name is
 * that SHA-256).
 */
const sha256Integrity = (sha256: string): string =>
  `sha256-${toBase64(fromHex(sha256) ?? new Uint8Array())}`;

/** The package graph a build is of, as the list `bundlesRevoked` reads: none for a build of no packages. */
const graphsOf = (graph: string | undefined): string[] =>
  graph === undefined ? [] : [graph];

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

/** A CSP hash source for an inline script with exactly `text`. */
const hashSource = async (text: string): Promise<string> => {
  const digest = new Uint8Array(
    await crypto.subtle.digest("SHA-256", encoder.encode(text))
  );
  return `'sha256-${btoa(String.fromCodePoint(...digest))}'`;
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
  /** The addresses of the pages in this release (`AppVersionManifest.pages`). */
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
