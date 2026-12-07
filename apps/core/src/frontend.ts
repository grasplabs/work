import { frontendAssets } from "@grasp-os/shared/content-security-policy";
import { requestErrors } from "@grasp-os/shared/errors";
import { interviewPagePath } from "@grasp-os/shared/interview-links";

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
 * The frontend's entry module, as its page loads it: the build names it
 * `<script type="module" crossorigin src="/assets/<name>.js">`.
 */
const entryScript = new RegExp(
  `<script\\b[^>]*\\btype="module"[^>]*\\bsrc="${frontendAssets}(?<file>[^"/]+\\.js)"`,
  "u"
);

/** The frontend build this isolate serves, once read (`frontendBuild`). */
let servedBuild: string | null | undefined;

/**
 * The build of the frontend core serves: its entry file's name, which the
 * page names its own build by (`entryBuild`), read from the frontend's
 * page in `assets` once per isolate, as a release brings new isolates
 * with its files; null where the page loads no entry (core without a
 * frontend). The same on-prem, where core serves the frontend's files
 * too (on-prem/assets.ts). A read that fails is tried again next time.
 */
export const frontendBuild = async (
  assets: Fetcher
): Promise<string | null> => {
  if (servedBuild !== undefined) {
    return servedBuild;
  }
  // The static files read the path alone (as the compiler's reads do).
  const page = await assets.fetch("https://assets/");
  if (!page.ok) {
    await page.body?.cancel();
    return null;
  }
  servedBuild = entryScript.exec(await page.text())?.groups?.file ?? null;
  return servedBuild;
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
  if (pathname !== interviewPagePath) {
    const cacheControl = cacheControlOf(pathname, page);
    if (cacheControl === null) {
      return page;
    }
    const cached = new Response(page.body, page);
    cached.headers.set("cache-control", cacheControl);
    return cached;
  }
  // The interview's page carries its link's secret: no referrer, whatever
  // it links to, and no copy kept.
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
