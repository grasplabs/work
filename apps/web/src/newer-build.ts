import { frontendAssets } from "@grasp-os/shared/content-security-policy";
import { entryBuild } from "@grasp-os/shared/error-reports";
import type { RouterHistory } from "@tanstack/react-router";

// A page open across a release of Grasp: the rule, in this one place.
//
// A page that knows a newer build is live loads anew at the next
// path-changing navigation the person starts, unless something they sent
// is still on its way: then that navigation stays client-side, and the
// next one loads anew.
//
// As SvelteKit's `updated`: on the next navigation once a new version is
// known, a full document load of where the person goes, instead of a
// client-side one. Core says which build it serves in the first answer of
// every connection (`liveBuild`, from core-connection.ts), and a release
// drops every connection, so the page hears of it as it connects again:
// nothing asks on a timer. Nothing is shown and nothing is asked: the
// person only ever sees where they went, on the new build. Never under
// their hands: only as they go somewhere, never from an answer coming in.
//
// A full load keeps what a client-side navigation keeps: what is typed in
// a chat's box or the onboarding's is in the browser's storage, a change
// waiting with Undo goes and the browser asks before leaving
// (use-grace.ts), and an App's unsaved edits have the browser ask before
// leaving (page-frame.tsx). A question still on its way (`onItsWay`) is
// only in this page, which is why it holds the load off.
//
// Back and Forward stay client-side: the browser has gone there already.
// A change of the search alone (a filter, a tab) never loads anew. An App
// frame that starts as its page is opened loads the page anew first
// (`loadsAnew`, page-frame.tsx); one that starts again for a new version
// of the App never does.

/** This page's build, when it is a built one: its entry file's name (`entryBuild`). */
let ownBuild: string | undefined;

/** Whether core said a build other than this page's is live. */
let newer = false;

/** How many things the person sent are still on their way (`onItsWay`). */
let underWay = 0;

/**
 * Tells the page which build it is: `entry`, the URL of its entry module
 * (main.tsx's `import.meta.url`). A page off the development server runs
 * no built entry, and never loads anew: its sources change under it with
 * every edit, which hot reload brings in.
 */
export const runsEntry = (entry: string): void => {
  ownBuild = new URL(entry).pathname.startsWith(frontendAssets)
    ? entryBuild(entry)
    : undefined;
};

/** Tells the page which build core serves now: none where it serves none. */
export const liveBuild = (build: string | null | undefined): void => {
  if (ownBuild === undefined || build === null || build === undefined) {
    return;
  }
  newer = build !== ownBuild;
};

/**
 * Marks something the person sent as on its way: no navigation loads the
 * page anew until what this returns is called, once it arrived or failed.
 */
export const onItsWay = (): (() => void) => {
  underWay += 1;
  let arrived = false;
  return () => {
    if (!arrived) {
      arrived = true;
      underWay -= 1;
    }
  };
};

/** Whether the person's next way elsewhere loads the page anew. */
export const loadsAnew = (): boolean => newer && underWay === 0;

/**
 * Has each navigation the person starts to another path load the page
 * anew while `loadsAnew`, before any other check of `history` runs: the
 * browser then asks before leaving where a page holds what would be lost,
 * and the person who stays keeps the page as it was. Never the browser's
 * question of its own (`enableBeforeUnload`): leaving is only asked about
 * where a page holds something.
 */
export const loadAnewOnNavigation = (history: RouterHistory): void => {
  history.block({
    blockerFn: ({ action, currentLocation, nextLocation }) => {
      if (
        (action !== "PUSH" && action !== "REPLACE") ||
        nextLocation.pathname === currentLocation.pathname ||
        !loadsAnew()
      ) {
        return false;
      }
      window.location.assign(nextLocation.href);
      return true;
    },
    enableBeforeUnload: false,
  });
};
