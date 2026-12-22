import { frontendAssets } from "@grasp-os/shared/content-security-policy";
import { entryBuild } from "@grasp-os/shared/error-reports";
import type { RouterHistory } from "@tanstack/react-router";

import { notYetInTab, rememberInTab } from "./first-in-tab.ts";

// A page open across a release of Grasp: the rule, in this one place.
//
// A page that knows a different build is live loads the target anew at
// the next path-changing navigation the person starts, at most once per
// live build, and never while something they sent or are recording is
// still on its way. Nothing else ever reloads because of a build
// difference.
//
// As SvelteKit's `updated`: on the next navigation once a new version is
// known, a full document load of where the person goes, instead of a
// client-side one. Core says which build it serves in the first round
// trip of every connection (`liveBuild`, from core-connection.ts), and a
// release drops every connection, so the page hears of it as it connects
// again: nothing asks on a timer. Nothing is shown and nothing is asked:
// the person only ever sees where they went, on the new build.
//
// - The person's navigation only: a link or a press that goes to another
//   path (`PUSH`), or one that takes the place of this entry (`REPLACE`,
//   loaded in its place too, so Back never returns to what was left, a
//   deleted App say). Back and Forward stay client-side: the browser has
//   gone there already. A change of the search alone (a filter, a tab)
//   never loads anew, nor does an App's frame starting, or anything
//   coming in from core.
// - Or an App's frame whose document never answered as it started
//   (`loadAnewForFailedStart`), before any of the App's code ran: this
//   page may no longer speak to the frames core serves now, so it loads
//   itself anew in place, the failure shown until then (and after, if
//   the person stays). Under the same rule: once per live build, never
//   while something is on its way.
// - Once per live build: the page remembers, in the tab's storage, each
//   live build it loaded anew for, and never does so again for that
//   build. So a page whose load doesn't bring the live build (an old
//   copy of Grasp's page somewhere on the way, a release still rolling
//   out) loads anew at most once, and goes on client-side after. Only a
//   load that happened counts: it is remembered as the page goes
//   (`pagehide`), so a person who stays when the browser asks before
//   leaving leaves it all as it was, and their next navigation loads
//   anew. Where the tab keeps no storage, it never loads anew: it can't
//   tell a second time from a first.
// - Not while something is on its way (`onItsWay`): every call to core
//   the page has waiting (`CoreConnection.withSession`: a change, a file
//   going up, a read), a question before its first call goes and until
//   its chat's page opened, and dictation while it listens or writes down.
//   Then that navigation stays client-side, and the next one loads anew.
//
// A full load keeps what a client-side navigation keeps: what is typed in
// a chat's box or the onboarding's is in the browser's storage, a change
// waiting with Undo goes and the browser asks before leaving
// (use-grace.ts), and an App's unsaved edits and what was written in a
// reply on Home have the browser ask before leaving (page-frame.tsx,
// home/home-unsent.ts).

/** This page's build, when it is a built one: its entry file's name (`entryBuild`). */
let ownBuild: string | undefined;

/** The build core said is live, once it said one. */
let live: string | undefined;

/** How many things the person sent or records are on their way (`onItsWay`). */
let underWay = 0;

/** The live build this page last set out to load anew for, remembered as it goes. */
let leavingFor: string | undefined;

/** The tab's note of a load anew for live build `build`. */
const loadedFor = (build: string): string => `grasp_loaded_anew:${build}`;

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

/**
 * Tells the page which build core serves now: none where it serves none,
 * and undefined where it couldn't say, which changes nothing.
 */
export const liveBuild = (build: string | null | undefined): void => {
  if (build !== undefined) {
    live = build ?? undefined;
  }
};

/**
 * Marks something the person sent or records as on its way: no navigation
 * loads the page anew until what this returns is called, once it arrived,
 * failed or stopped. Calling it again does nothing.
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

/**
 * The live build this page may load anew for now, by the rule above:
 * another than its own, not loaded anew for in this tab yet, and nothing
 * on its way.
 */
const newerBuild = (): string | undefined =>
  ownBuild === undefined ||
  live === undefined ||
  live === ownBuild ||
  underWay > 0 ||
  !notYetInTab(loadedFor(live))
    ? undefined
    : live;

/**
 * Loads the page anew in place, where an App's frame's document never
 * answered as it started, if the rule above lets it (see the header).
 */
export const loadAnewForFailedStart = (): void => {
  const build = newerBuild();
  if (build !== undefined) {
    leavingFor = build;
    window.location.reload();
  }
};

/**
 * Has each navigation the person starts to another path load the page
 * anew by the rule above, before any other check of `history` runs: the
 * browser then asks before leaving where a page holds what would be lost,
 * and the person who stays keeps the page as it was. Never the browser's
 * question of its own (`enableBeforeUnload`): leaving is only asked about
 * where a page holds something.
 */
export const loadAnewOnNavigation = (history: RouterHistory): void => {
  // Whatever ends the page after it set out to load anew (that load, or
  // another the person started) brings a fresh load or none.
  window.addEventListener("pagehide", () => {
    if (leavingFor !== undefined) {
      rememberInTab(loadedFor(leavingFor));
    }
  });
  history.block({
    blockerFn: ({ action, currentLocation, nextLocation }) => {
      if (
        (action !== "PUSH" && action !== "REPLACE") ||
        nextLocation.pathname === currentLocation.pathname
      ) {
        return false;
      }
      const build = newerBuild();
      if (build === undefined) {
        return false;
      }
      leavingFor = build;
      if (action === "REPLACE") {
        window.location.replace(nextLocation.href);
      } else {
        window.location.assign(nextLocation.href);
      }
      return true;
    },
    enableBeforeUnload: false,
  });
};
