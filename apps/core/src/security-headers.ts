import type { AiProviderId } from "@grasp-os/shared/ai-providers";
import { appPicturesPrefix } from "@grasp-os/shared/apps";
import {
  brainExportsPath,
  brainOwnExportPath,
} from "@grasp-os/shared/brain-exports";
import { chatFilesPrefix, webIconPath } from "@grasp-os/shared/chat";
import { catalogLogoPath } from "@grasp-os/shared/connect";
import {
  frontendDirectives,
  interviewDirectives,
  policy,
} from "@grasp-os/shared/content-security-policy";
import { strictTransportSecurity } from "@grasp-os/shared/http";
import { organizationLogoPrefix } from "@grasp-os/shared/organization";
import { isInterviewPagePath } from "@grasp-os/shared/page-paths";
import { pageSandbox } from "@grasp-os/shared/pages";
import { runFilesPath } from "@grasp-os/shared/run-files";

/**
 * The Content Security Policy of everything core serves at `pathname` on
 * Grasp's own address, a deployment people reach at `origin` whose Apps'
 * addresses `apps` matches (`frontendDirectives` says what each directive
 * is for); the interview page's also lets it reach its voice
 * conversation's hosts, for the deployment's `usual` providers
 * (`interviewDirectives`), and frames nothing.
 */
const contentSecurityPolicy = (
  origin: string,
  apps: string | undefined,
  pathname: string,
  usual: readonly AiProviderId[]
): string =>
  policy(
    isInterviewPagePath(pathname)
      ? interviewDirectives(origin, usual)
      : frontendDirectives(origin, apps)
  );

/** Where core serves the SDK docs (docs.ts), among the frontend's files. */
export const docsPath = "/docs";

/** Where the docs' build puts every script and stylesheet it loads. */
const docsAssets = `${docsPath}/_astro/`;

/** The hashes of the docs' inline code, as sources (docs.ts). */
export interface InlineHashes {
  readonly scripts: readonly string[];
  readonly styles: readonly string[];
  /** Of its elements' `style` attributes. */
  readonly styleAttributes: readonly string[];
}

/**
 * The policy of a docs page (docs.ts), on a deployment people reach at
 * `origin`: the frontend's, with the docs' own scripts and styles in
 * place of the frontend's, and their inline code by its hashes
 * (`inline`), as the release built it. Nothing injected into a page
 * later runs or applies. The docs post no forms and frame nothing.
 */
export const docsPolicy = (origin: string, inline: InlineHashes): string =>
  policy({
    "default-src": "'self'",
    "script-src": [`${origin}${docsAssets}`, ...inline.scripts].join(" "),
    // `'unsafe-hashes'` lets the hashes match `style` attributes too (the
    // highlighted code's colours): only those the docs have, so no other
    // attribute applies.
    "style-src": [
      `${origin}${docsAssets}`,
      ...inline.styles,
      ...(inline.styleAttributes.length === 0
        ? []
        : ["'unsafe-hashes'", ...inline.styleAttributes]),
    ].join(" "),
    "worker-src": "'none'",
    "img-src": `${origin}${docsPath}/ data:`,
    // The docs fetch only their own files (the next page, the search
    // index), the start page by its address without a `/` too.
    "connect-src": `${origin}${docsPath} ${origin}${docsPath}/`,
    "object-src": "'none'",
    "base-uri": "'none'",
    "form-action": "'none'",
    "frame-src": "'none'",
    "frame-ancestors": "'none'",
  });

/** Whether `pathname` is one of the docs' (docs.ts). */
export const isDocsPath = (pathname: string): boolean =>
  pathname === docsPath || pathname.startsWith(`${docsPath}/`);

/**
 * The policy of the document pages run in (page-frame.ts), for one
 * build, on the App's own address: App code nobody reviewed line by line,
 * so no network but its own address and the images, sounds and videos it
 * shows from https addresses, and no script but `inline`, the hash
 * sources of the document's own inline scripts, and `directories`, the
 * directory of the build's App modules and the kit's, there: a source
 * ending in `/` matches every path under it, the App's directory holds one
 * build's modules alone and never changes, and the kit's holds the
 * platform's own public code alone (page-frame.ts says how), so the policy
 * stays a few hundred bytes however many modules and kit files a page
 * loads. A document with neither runs no script. Only `ancestor`, Grasp's
 * own origin, may frame it; without one, nothing may.
 *
 * - `sandbox` (`pageSandbox`) holds even when it is opened on its own,
 *   not framed: no popups, no top-level navigation. It follows no link
 *   either (frame/bootstrap.ts): WebKit connected to the host of a clicked
 *   link to a new tab it then refused.
 * - Scripts only from those: no `'unsafe-inline'` (so no inline script
 *   or event handler the page writes into its page), no `data:` or
 *   `blob:` module, no eval. A page that renders HTML it was sent, or
 *   imports from a string, runs none of it.
 * - WebAssembly compiles (`'wasm-unsafe-eval'`, which permits WebAssembly
 *   and nothing of JavaScript: eval and `new Function` stay refused), and
 *   workers start from `blob:` addresses, under the App's own origin. A
 *   module worker imports, statically or not, from `blob:` addresses and
 *   the same two directories (`worker-src`; its imports are fetched as a
 *   worker's). None starts from `data:`: such a worker has an opaque
 *   origin, and WebKit gives the opaque-origin workers of every App
 *   framed in Grasp's page one Cache Storage, kept on disk. Either runs code put together as the page runs, which the
 *   build's hash doesn't pin: code a worker or a WebAssembly module runs
 *   may come from data the page was sent. Neither reaches further than
 *   the page: a worker inherits this whole policy (its own address alone,
 *   no eval), has no WebRTC and no document, and keeps what it stores
 *   under the App's own origin, which no other App's reaches; a
 *   WebAssembly module calls only what it is handed, and its network is
 *   the page's.
 * - Styles inline and from `data:` URLs, images and fonts from `data:`:
 *   how a page's CSS and assets come. Images, sounds and videos from
 *   `blob:` too: a file's preview (spec 10.7.5), which the page hands the
 *   frame as a `Blob`. Stylesheets, fonts, images, sounds and videos also
 *   from `files`, the directory of the build's App modules, where its
 *   packages' stylesheets, and the files they and its modules point at,
 *   are served, each only as its type (page-frame.ts
 *   `packageAssetResponse`): stylesheets and fonts from no other
 *   address, so a package's `@import` of another site, or its font
 *   there, loads nothing.
 * - Images, sounds and videos from any `https:` address besides (never
 *   plain `http:`): a page shows a picture where it is kept (a product's
 *   photo, a person's avatar, a map's tiles), as any web page does,
 *   rather than have every App copy it. It is a way out, taken knowingly:
 *   the address a page loads reaches that site, so a page can put what it
 *   read into one, as its `fetch` can't, and nothing records the
 *   addresses it loads; a site that answers with CORS lets it read the
 *   pixels back. Allowed over blocked, as the risk is bounded: what a
 *   page holds is only what its person may read through its App's
 *   functions (below), and the request carries nothing but its address,
 *   no `Referer` (every answer at an App's address sends `no-referrer`,
 *   `setSecurityHeaders`), so neither the App's address nor the code its
 *   frame opened with leaves in one.
 * - Nothing to connect to but its own address (`'self'`: fetch,
 *   WebSocket, beacons, EventSource), no frames, no form targets and no
 *   `<base>`. `Connection-Allowlist` (app-hosts.ts) holds it to its own
 *   origin and https addresses in Chromium, so the images, sounds and
 *   videos above load there too, while plain `http:`, WebSockets and
 *   WebRTC don't; what it fetches of an https address `connect-src`
 *   refuses all the same.
 *
 * A sandboxed frame may still load another address in its own place. This
 * policy says nothing about that; Grasp's page's does (`frame-src`, the
 * Apps' addresses alone), so the frame gets no further than another App's
 * address, which answers it nothing (app-hosts.ts), and the page notices
 * and stops the page (the frontend's page-host.ts).
 *
 * WebRTC is the one way out no directive closes in the browsers we test:
 * `connect-src` doesn't govern ICE, and `webrtc 'block'`, sent for the
 * browsers that come to enforce it, changes nothing yet. Chromium and
 * WebKit send a TURN server of the page's choosing packets. So the
 * frame closes it itself, before any of the page's code runs
 * (frame/bootstrap.ts): its WebRTC interfaces are taken away, and the page
 * can make no document of its own, the only place WebRTC (or a network
 * this policy doesn't govern) could come back from. That rests on this
 * policy: Trusted Types with one policy allowed, `default`, which the
 * bootstrap makes before any of the page's code runs, so the page can
 * make no other. Every sink of the HTML parser hands it the string, and
 * it refuses markup that names a nested document or a link (frame/bootstrap.ts
 * says exactly what), so no markup becomes a nested document, and the
 * bootstrap closes the ways that don't parse markup. A browser that
 * doesn't enforce Trusted Types is told so, and runs no page. The pages'
 * lint rules against WebRTC (@grasp-os/compiler's page-rules.ts) only
 * tell an author early; nothing relies on them. The browser tests try
 * every way, in every engine (e2e/page-attacks.e2e.ts).
 *
 * What a page is handed stays bounded besides: only what its person may
 * already read through that App's functions, which reach only the
 * connections and resources an admin granted the App
 * (page-delivery.ts). What this policy adds is that the code which runs
 * is the build core opened, and that nothing it writes leaves the frame
 * but through its App (a declared link opens as page-links.ts says) or in
 * the address of an image, sound or video it shows (above).
 */
export const pageFramePolicy = ({
  inline = [],
  directories = [],
  files,
  ancestor,
}: {
  inline?: readonly string[];
  directories?: readonly string[];
  files?: string;
  ancestor?: string;
} = {}): string => {
  const runs = inline.length + directories.length > 0;
  const from = (sources: string): string =>
    files === undefined ? sources : `${sources} ${files}`;
  return policy({
    sandbox: pageSandbox,
    "default-src": "'none'",
    "script-src": runs
      ? [...inline, ...directories, "'wasm-unsafe-eval'"].join(" ")
      : "'none'",
    "style-src": from("data: 'unsafe-inline'"),
    "img-src": from("data: blob: https:"),
    "font-src": from("data:"),
    "media-src": from("data: blob: https:"),
    "connect-src": "'self'",
    "worker-src": runs ? ["blob:", ...directories].join(" ") : "'none'",
    "frame-src": "'none'",
    "form-action": "'none'",
    "base-uri": "'none'",
    "frame-ancestors": ancestor ?? "'none'",
    // Every sink of the HTML parser takes a string only through the
    // bootstrap's `default` policy, and the page may make no other: it
    // can't write markup into a nested document (frame/bootstrap.ts).
    // `webrtc 'block'` is the standard's word on WebRTC, which no browser
    // we test enforces yet.
    "require-trusted-types-for": "'script'",
    "trusted-types": "default",
    webrtc: "'block'",
  });
};

/**
 * The policy of every answer on the path of catalog logos (connections.ts):
 * Logo.dev's logos, raster images only. Were one an SVG,
 * which can carry script: shown in an `<img>`, an SVG runs none; opened on
 * its own, as a document, this policy runs none either: nothing
 * loads, and `sandbox` gives it an opaque origin, so nothing in it reaches
 * this origin's cookies or storage. Inline styles stay, as SVGs draw with
 * them.
 */
export const catalogLogoPolicy = `${policy({
  "default-src": "'none'",
  "style-src": "'unsafe-inline'",
  "img-src": "data:",
  "frame-ancestors": "'none'",
})}; sandbox`;

/**
 * Whether `pathname` is where an App file's, a run file's, a Brain
 * export's, the organization's logo's, a chat's picture's or an App
 * version's picture's bytes are sent.
 */
const isFileContentPath = (pathname: string): boolean =>
  (pathname.startsWith(`${runFilesPath}/`) && pathname.endsWith("/content")) ||
  pathname === brainExportsPath ||
  pathname === brainOwnExportPath ||
  pathname.startsWith(organizationLogoPrefix) ||
  pathname.startsWith(chatFilesPrefix) ||
  pathname.startsWith(appPicturesPrefix);

/** Where a response is served: Grasp's own address, or an App's. */
export interface ServedAt {
  /** Grasp's own origin, as people reach it (`SIGN_IN.origin`). */
  origin: string;
  /** The source matching every App's address (@grasp-os/shared/app-addresses). */
  apps: string | undefined;
  /** The deployment's usual AI providers (the interview's policy). */
  usual: readonly AiProviderId[];
  /** Whether the request came to an App's address (app-hosts.ts). */
  app: boolean;
}

/**
 * What any answer at an App's address but a frame's own document is held
 * to (app-hosts.ts `atAppAddress`): should a frame be sent to it, a
 * document of an origin of none, which runs nothing and no other frame
 * reaches into: no page of the App's can use its window's own browser
 * interfaces (a cookie setter the frame's start-up script never locked),
 * and no page frames it at all.
 */
export const inertAppPolicy =
  "sandbox; default-src 'none'; frame-ancestors 'none'";

/**
 * What an SVG of an App's packages is held to, served at its address
 * (page-frame.ts): `inertAppPolicy`, but for the inline styles an SVG
 * draws with, which run no script and fetch nothing.
 */
export const inertSvgPolicy =
  "sandbox; default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'";

/**
 * What a save link's attachment at an App's address is held to
 * (app-hosts.ts): `inertAppPolicy`, but framed by Grasp's own address
 * (`host`) alone, as the frame it is saved from is: WebKit saves no
 * download a frame's navigation brings whose policy refuses the frame's
 * ancestors.
 */
export const savedFilePolicy = (host: string): string =>
  `sandbox; default-src 'none'; frame-ancestors ${host}`;

/**
 * Sets the security headers on a response core sends for `url`, as
 * `at` says where. HSTS goes only on https, since browsers ignore it over
 * http (local development). A route may send a stricter referrer policy
 * of its own; it is kept.
 *
 * On an App's address, every answer keeps the policy its route set (a
 * frame's document names its build's scripts), and one without gets a
 * frame's that runs nothing; none is read by another origin
 * (`Cross-Origin-Resource-Policy`), and none sends a referrer. On Grasp's
 * own, everything on the path of catalog logos gets its policy
 * (`catalogLogoPolicy`) and is read by no other origin, and the rest the
 * frontend's, the docs' answers their own.
 */
export const setSecurityHeaders = (
  headers: Headers,
  url: URL,
  at: ServedAt
): void => {
  if (at.app) {
    // Inert unless its route gave it a policy (app-hosts.ts `atAppAddress`).
    if (!headers.has("content-security-policy")) {
      headers.set("content-security-policy", inertAppPolicy);
    }
    headers.set("cross-origin-resource-policy", "same-origin");
    // Nothing of an App's address leaves in a `Referer`: not the one-time
    // code a frame opens with, nor the address to another site.
    headers.set("referrer-policy", "no-referrer");
  } else if (url.pathname.startsWith(`${catalogLogoPath}/`)) {
    // Connect caches the bytes. Recheck visibility even after a miss or sign-out.
    headers.set("cache-control", "private, no-store");
    headers.set("content-security-policy", catalogLogoPolicy);
    // Drawn by this origin's pages alone: no other site embeds a logo, or
    // learns from one which connectors this deployment holds.
    headers.set("cross-origin-resource-policy", "same-origin");
  } else if (url.pathname === webIconPath) {
    // A web source's icon (web-icons.ts): another site's bytes, an image
    // only, held to what a catalog logo is.
    headers.set("content-security-policy", catalogLogoPolicy);
    headers.set("cross-origin-resource-policy", "same-origin");
  } else if (isFileContentPath(url.pathname)) {
    // A run file's or a Brain export's bytes
    // (workflows/run-file-downloads.ts, brain/export-routes.ts), always an
    // attachment, or the
    // organization's logo (organization-logo.ts), a chat's picture
    // (chat-file-route.ts) or an App version's (app-pictures.ts), an
    // image only: should a
    // browser open one as a document anyway, a sandbox that runs nothing,
    // loads nothing and isn't read by another site.
    headers.set("content-security-policy", "default-src 'none'; sandbox");
    headers.set("cross-origin-resource-policy", "same-origin");
  } else {
    // The docs' answers carry their own, naming their inline code (docs.ts).
    if (!(isDocsPath(url.pathname) && headers.has("content-security-policy"))) {
      headers.set(
        "content-security-policy",
        contentSecurityPolicy(at.origin, at.apps, url.pathname, at.usual)
      );
    }
    // A page opened from another site keeps no handle on its opener, and
    // that site none on it: a page's frame could otherwise post what it
    // read to `top.opener`, which no policy of its own stops. Popups the
    // page opens itself (a provider's sign-in) keep theirs.
    headers.set("cross-origin-opener-policy", "same-origin-allow-popups");
  }
  headers.set("x-content-type-options", "nosniff");
  if (headers.get("referrer-policy") !== "no-referrer") {
    headers.set("referrer-policy", "strict-origin-when-cross-origin");
  }
  if (url.protocol === "https:") {
    headers.set("strict-transport-security", strictTransportSecurity);
  }
};
