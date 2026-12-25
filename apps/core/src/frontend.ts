import { frontendAssets } from "@grasp-os/shared/content-security-policy";
import { entryBuild } from "@grasp-os/shared/error-reports";
import { requestErrors } from "@grasp-os/shared/errors";
import { isInterviewPagePath } from "@grasp-os/shared/page-paths";
import { sharedRun } from "@grasp-os/shared/shared-runs";
import type { SharedRun } from "@grasp-os/shared/shared-runs";

import { docsResponse } from "./docs.ts";
import { errorResponse } from "./errors.ts";
import { isDocsPath } from "./security-headers.ts";

// The frontend's files (apps/web), which core serves through its static
// files binding: every path no route of core's takes (routes.ts).

/**
 * Whether `pathname` is the frontend's page (`/`) or one of the files its
 * build makes (`frontendAssets`): paths no route of core's takes, so
 * served without loading core's routes (entry.ts). A first load asks for
 * one page and some 170 of those files.
 */
export const isFrontendFile = (pathname: string): boolean =>
  pathname === "/" || pathname.startsWith(frontendAssets);

/**
 * The frontend build in `assets`: its entry module's name, read from its
 * page as a browser reads it (the first `<script type="module">` with a
 * `src` under `frontendAssets`, whatever its attributes' order or quotes),
 * named as the page names its own (`entryBuild`). Null where the page
 * loads no entry (core without a frontend); a page that can't be read
 * throws.
 */
const readFrontendBuild = async (assets: Fetcher): Promise<string | null> => {
  // The static files read the path alone (as the compiler's reads do).
  const page = await assets.fetch("https://assets/");
  if (!page.ok) {
    await page.body?.cancel();
    throw new Error(`The frontend's page answered ${page.status}`);
  }
  let entry: string | undefined;
  await new HTMLRewriter()
    .on(`script[type="module"][src^="${frontendAssets}"]`, {
      element: (script) => {
        entry ??= script.getAttribute("src") ?? undefined;
      },
    })
    .transform(page)
    .arrayBuffer();
  return entry === undefined
    ? null
    : entryBuild(new URL(entry, "https://assets/").href);
};

/** The frontend build each static files binding serves, once read (`frontendBuild`). */
const servedBuilds = new WeakMap<Fetcher, string | null>();

/** The reads of it under way, for each binding (`sharedRun`). */
const buildReads = new WeakMap<
  Fetcher,
  Map<string, SharedRun<string | null>>
>();

/** How long a read of the frontend's page may take before another starts in its place. */
const buildReadMs = 10_000;

/**
 * The build of the frontend core serves (`readFrontendBuild`), read once
 * per isolate, as a release brings new isolates with its files: the
 * connections opened while it is read share that one read (`sharedRun`,
 * never awaiting another request's promise), and one that failed keeps
 * nothing, so the next connection reads again. The same on-prem, where
 * core serves the frontend's files too (on-prem/assets.ts).
 */
export const frontendBuild = async (
  assets: Fetcher
): Promise<string | null> => {
  const known = servedBuilds.get(assets);
  if (known !== undefined) {
    return known;
  }
  const reads =
    buildReads.get(assets) ?? new Map<string, SharedRun<string | null>>();
  buildReads.set(assets, reads);
  const build = await sharedRun(
    reads,
    "frontend",
    buildReadMs,
    async () => await readFrontendBuild(assets)
  );
  servedBuilds.set(assets, build);
  return build;
};

/** An escaped `/` or `\`, which decoding turns into a path separator. */
const escapedSeparator = /%(?:2f|5c)/iu;

/**
 * Whether `pathname` (as the URL parser left it) means another path once
 * decoded: an escaped separator, or a segment that decodes to `.` or `..`.
 */
const isAmbiguousPath = (pathname: string): boolean =>
  escapedSeparator.test(pathname) ||
  pathname.split("/").some((segment) => {
    let decoded: string;
    try {
      decoded = decodeURIComponent(segment);
    } catch {
      return true;
    }
    return decoded === "." || decoded === "..";
  });

/**
 * A file the frontend's build named by its content's hash (Vite's
 * `assets/<name>-<hash>.<ext>`): it never changes under that name.
 */
const hashedAsset = /^\/assets\/[^/]+-[\w-]{8,}\.[a-z\d]+$/iu;

/** The build's entry module, which its page alone loads (Vite's `index-<hash>.js`). */
const entryModule = /^\/assets\/index-[\w-]{8,}\.js$/u;

/**
 * What a page gets for its entry module where this release has no such file:
 * the page came from the release before, as a new one was put in place, and
 * would stay empty. It loads again, each second for 20 at most, and by then
 * has the page of the files that are here.
 */
const loadAgain = `const key = "grasp.entry-gone";
const now = Date.now();
const first = Number(sessionStorage.getItem(key));
const since = now - first < 60000 ? first : now;
sessionStorage.setItem(key, String(since));
if (now - since < 20000) {
  setTimeout(() => location.reload(), 1000);
}
`;

/** Seconds a hashed file may be kept: a year, as long as caches keep anything. */
const hashedAssetMaxAge = 31_536_000;

/**
 * How long a browser may keep `page`, served at `pathname`. A deployment
 * in a dispatch namespace answers every static file `max-age=0` (GRA-430),
 * so core says it: a hashed file for a year, unchanged; any page
 * (index.html, for the frontend's own routes too, and for a hashed name
 * that isn't there) only once checked again, so a release reaches everyone
 * on their next load.
 */
const cacheControlOf = (pathname: string, page: Response): string | null => {
  if (!page.ok) {
    return null;
  }
  const html = page.headers.get("content-type")?.includes("text/html") ?? false;
  if (html) {
    return "no-cache";
  }
  return hashedAsset.test(pathname)
    ? `public, max-age=${hashedAssetMaxAge}, immutable`
    : null;
};

/** The frontend's files; unknown paths get index.html (single-page app). */
const pageResponse = async (
  pathname: string,
  request: Request,
  env: Env
): Promise<Response> => {
  const page = await env.ASSETS.fetch(request);
  if (!isInterviewPagePath(pathname)) {
    const cacheControl = cacheControlOf(pathname, page);
    if (cacheControl === "no-cache" && entryModule.test(pathname)) {
      await page.body?.cancel();
      return new Response(loadAgain, {
        headers: {
          "cache-control": "no-store",
          "content-type": "text/javascript",
        },
      });
    }
    if (cacheControl === null) {
      return page;
    }
    const cached = new Response(page.body, page);
    cached.headers.set("cache-control", cacheControl);
    return cached;
  }
  // The interview's page: no referrer, whatever it links to, and no copy
  // kept.
  const kept = new Response(page.body, page);
  kept.headers.set("referrer-policy", "no-referrer");
  kept.headers.set("cache-control", "no-store");
  return kept;
};

/**
 * The frontend's files, the docs among them (docs.ts); unknown paths get
 * index.html (single-page app). Never at a path the browser and the
 * static files would read differently: the browser matches the page's policy on the path as
 * written, so `/assets/..%2Fdocs/…` passes as one of the frontend's
 * files, while the static files decode it into another path, from which
 * core would answer. No file of the frontend has such a path.
 */
export const frontendResponse = async (
  pathname: string,
  request: Request,
  env: Env,
  requestId: string
): Promise<Response> => {
  if (isAmbiguousPath(pathname)) {
    return errorResponse(
      404,
      requestErrors.create("request.not_found"),
      requestId
    );
  }
  return isDocsPath(pathname)
    ? await docsResponse(request, env)
    : await pageResponse(pathname, request, env);
};
