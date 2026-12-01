import type { PageState } from "./page-host.ts";

// When a frame starts afresh (page-frame.tsx): on another version, or as
// its page asks once a route's code didn't load; and, for the App's
// preview, by itself: a frame that failed takes no updates, so a newer
// revision of the draft is what may fix it.

/** Whether the page runs: as it is, or while its preview works on it. */
export const runs = (state: PageState): boolean =>
  state.status === "running" ||
  state.status === "fixing" ||
  state.status === "behind";

/** How a frame takes what its page says next (`takeState`). */
export type StateAnswer =
  /** Starts afresh, on the version current now. */
  | "afresh"
  /** Asks first, once: the page holds unsaved edits (spec 11.5). */
  | "ask"
  | "show"
  | "ignore";

/**
 * How a frame whose page is in `now` takes `next`, what its page says
 * next (`FramedPage`): another version to show starts it afresh, or asks
 * first while the page holds unsaved edits (`guarded`). So does `lost`
 * (a route's code didn't load, page-host.ts), but only from a page that
 * runs, and once for the frame's life (`lostTaken`, what the frame holds
 * from here): any code of the page can say it, so it is ignored after,
 * until another version goes live (which takes it again) or the person
 * tries again (page-frame.tsx), and never keeps the frame starting again.
 */
export const takeState = (
  now: PageState,
  next: PageState,
  { guarded, lostTaken }: { guarded: boolean; lostTaken: boolean }
): { answer: StateAnswer; lostTaken: boolean } => {
  if (next.status !== "updated") {
    return { answer: "show", lostTaken };
  }
  if (next.lost === true && (lostTaken || !runs(now))) {
    return { answer: "ignore", lostTaken };
  }
  return { answer: guarded ? "ask" : "afresh", lostTaken: next.lost === true };
};

/**
 * Where a preview's frame in `state` stands at the draft's revision `now`:
 * whether it starts afresh, and the revision it holds from here
 * (`startedAt`, the one its start began at; none while it runs, or when
 * it began before the draft was read). A start that failed starts afresh
 * once the draft is past the revision it began at, which a write landing
 * while it started already is. A frame that ran, or whose start's
 * revision isn't known, holds the revision it failed at, and starts
 * afresh only past that.
 */
export const afterStart = (
  state: PageState,
  now: number | undefined,
  startedAt: number | undefined
): { startedAt: number | undefined; afresh: boolean } => {
  if (runs(state)) {
    return { startedAt: undefined, afresh: false };
  }
  if (state.status !== "failed" || now === undefined) {
    return { startedAt, afresh: false };
  }
  if (startedAt === undefined || now <= startedAt) {
    return { startedAt: startedAt ?? now, afresh: false };
  }
  return { startedAt: now, afresh: true };
};
