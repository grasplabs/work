import type { PageBundle } from "./pages.ts";

/**
 * The revision a preview of a checkpoint of an App's draft carries
 * (`apps.preview.open` with `checkpoint`): no draft
 * is ever at it (a draft starts at 0, before its first write), so
 * every call of that preview (function, query, stream) is refused, the
 * latest version's too, and nothing it reports is kept. Read-only by
 * construction.
 */
export const readOnlyRevision = -1;

/**
 * The build a frame of a draft's preview shows, which its reports name and
 * its updates are asked from: the draft at its revision
 * (`readOnlyRevision` for a checkpoint opened read-only), or a
 * version of the App, shown while the draft changes nothing or its page
 * doesn't build. Only the draft's own revision counts toward the agent's
 * check of the draft. Its calls name nothing of it: they run on the draft
 * as it is, at the draft's own address.
 */
export type PreviewAt = number | { appVersion: number };

/** What a frame showing `refresh` names (`PreviewAt`). */
export const shownAt = ({
  revision,
  appVersion,
}: Pick<PreviewRefresh, "revision" | "appVersion">): PreviewAt =>
  appVersion === undefined ? revision : { appVersion };

/**
 * A page of an App's draft, ready for a frame, as
 * `PageBundle` is for a running App (`apps.preview.open`): at the draft's
 * revision instead of a version, with its pages' addresses, in its
 * `refresh` while it follows the draft's writes, else in its `pages`.
 */
export type PreviewBundle = PreviewOpened & (PreviewFollowing | PreviewFixed);

/** What every open of a preview answers (`PreviewBundle`). */
interface PreviewOpened extends Omit<PageBundle, "version" | "pages"> {
  /**
   * The draft's revision the build it opens on is of, which may be behind
   * the draft's newest while that one builds (the frame takes it as an
   * update); `readOnlyRevision` for a checkpoint or a version opened
   * read-only. A frame that takes updates names what its `refresh` shows
   * (`shownAt`) in its reports.
   */
  revision: number;
  /**
   * The draft's newest change has no page that builds: the frame opened on
   * what stands in for it, the last build of the draft that built (an
   * earlier revision, `refresh.revision`) or else the App's latest version
   * (`refresh.appVersion`), its calls on the draft as it is, and takes the
   * draft's next write that builds. The problem is being fixed meanwhile.
   */
  fallback?: true;
  /**
   * The frame opened on the last build that built while a newer one is on
   * its way: of an earlier revision (`refresh.revision`), or of this one
   * by the release before's compiler or kit. It asks for the build of the
   * revision it knows of, and takes it in place, or starts afresh on it.
   */
  behind?: true;
  /**
   * The open waited for its build, as core kept none (the first open of
   * a release, or of a build the sweep took): any other open answers at
   * once (`PreviewStart.cold`).
   */
  cold?: true;
}

/** An open of the draft as it is now, which follows its writes (`PreviewBundle`). */
interface PreviewFollowing {
  /**
   * The pages' modules, as the frame opened them: what later builds
   * are measured against (`PreviewBuilt`). Its pages' addresses with them
   * (`PreviewRefresh.pages`).
   */
  refresh: PreviewRefresh;
  pages?: never;
}

/** An open of a checkpoint or a version, read-only: it never updates (`PreviewBundle`). */
interface PreviewFixed {
  refresh?: never;
  /** Its pages' addresses, as its build's route tree names them (`PreviewRefresh.pages`). */
  pages: string[];
}

/**
 * An App's draft's pages at one revision, for the preview's frame to
 * import and swap in with React Fast Refresh: their route tree's module's
 * address, among the modules core staged for the preview, which the frame
 * loads from core as it imports it, only those it hasn't loaded yet, and
 * the CSS of that revision.
 */
export interface PreviewRefresh {
  /** The draft's revision it was built from. */
  revision: number;
  /** The address of the route tree's module. */
  entry: string;
  /** The App's modules it loads, its own among them: each one's UTF-8 bytes, by address. */
  modules: Record<string, number>;
  css: string;
  /**
   * The kit's files its frame's import map names, every file of the kit
   * it was built on, each by the hash of its bytes: an update on another
   * release's kit can't come in through Refresh, as the frame's import
   * map is fixed once it loaded.
   */
  kit: string[];
  /** How many of `kit`'s files the frame loads as it opens: what its start's log counts. */
  kitOpened: number;
  /**
   * The files of the App's packages it loads, by address, each with the
   * name its frame's import map points that address at, which carries the
   * SHA-256 the map names as its integrity (core's
   * apps/pages/frame/document.ts): an update loading a file the map points
   * nowhere, or elsewhere, can't come in through Refresh, as the map is fixed
   * once it loaded, and the browser would load that file unchecked, or not at
   * all.
   */
  packages: Record<string, string>;
  /**
   * The address of each of its pages, as its route tree names it
   * (`orders/route.tsx` and `orders/index.tsx` are `/orders`), `/` first:
   * the pages the preview lists to go to, of the build it shows.
   */
  pages: string[];
  /**
   * The App's version it is of, when it shows one rather than the draft's
   * changes: a draft that changes nothing shows the App's latest, as does
   * a frame in place of a draft whose pages don't build.
   */
  appVersion?: number;
}

/**
 * What a draft's watch pushes of its preview (`DraftTold.preview`) once a
 * build of its revision settled: the build of its pages for an open
 * frame to swap in (`refresh`: addresses and sizes, never code), which
 * the frame imports from its App's address under the cookie it opened
 * with; or why it didn't build (`failed`, an error's code), the frame
 * keeping what it shows. Whether a frame takes the build, swaps in another
 * version of the App, or keeps what it shows is the page's to decide, by
 * what it shows.
 */
export type PreviewBuilt = { refresh: PreviewRefresh } | { failed: string };

/**
 * A problem a preview of a draft reported (`apps.preview.report`), or
 * one its server code failed with: text the draft's code wrote, held to
 * size, and only ever read as data.
 */
export interface PreviewProblem {
  /** On one of the draft's pages, or in its server code. */
  source: "page" | "server";
  /** The route it happened at, or the server method that failed. */
  at: string;
  /**
   * `warning`: what a draft's check shows and never fails on: a
   * `console.error` call of the kit's, such as React's development
   * warnings, or a call that asked for what a preview can't reach
   * (`isOutOfReach` in preview-reach.ts).
   */
  kind: "error" | "rejection" | "console" | "failed" | "warning";
  message: string;
  stack?: string;
}
