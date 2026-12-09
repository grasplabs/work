import type { DraftTold } from "@grasp-os/shared/drafts";

import type { PageState } from "./page-host.ts";

// When the App's preview starts its frame afresh by itself (page-frame.tsx):
// a frame that failed takes no updates, so a newer revision of the draft,
// or another build core pushed of it, is what may fix it.

/**
 * Where a preview's frame in `state` stands at the draft's revision `now`:
 * whether it starts afresh, and the revision it holds from here
 * (`startedAt`, the one its start began at; none while it runs, or when
 * it began before the draft was read). A start that failed starts afresh
 * once the draft is past the revision it began at, which a write landing
 * while it started already is, or once core pushed another build of the
 * draft than the one its start began with (`rebuilt`), whatever its
 * revision: one built again after a file of its packages was found gone
 * (core's app-preview.ts `packageFilesGone`) after the start gave up. A
 * frame that ran, or whose start's revision isn't known, holds the
 * revision it failed at, and starts afresh only past that, or on another
 * build.
 */
export const afterStart = (
  state: PageState,
  now: number | undefined,
  startedAt: number | undefined,
  rebuilt = false
): { startedAt: number | undefined; afresh: boolean } => {
  if (
    state.status === "running" ||
    state.status === "fixing" ||
    state.status === "behind"
  ) {
    return { startedAt: undefined, afresh: false };
  }
  if (state.status !== "failed" || now === undefined) {
    return { startedAt, afresh: false };
  }
  if (rebuilt) {
    return { startedAt: now, afresh: true };
  }
  if (startedAt === undefined || now <= startedAt) {
    return { startedAt: startedAt ?? now, afresh: false };
  }
  return { startedAt: now, afresh: true };
};

/**
 * Whether `built`, the newest build of the preview core pushed, is
 * another than `atStart`, the one the frame's start began with: a build
 * to start afresh on (`afterStart`), never only why one failed.
 */
const anotherBuild = (
  built: DraftTold | undefined,
  atStart: DraftTold | undefined
): boolean =>
  built !== atStart &&
  built?.preview !== undefined &&
  "refresh" in built.preview;

/**
 * `afterStart`, with the builds of the preview core pushed: `built`, the
 * newest, and `atStart`, the one the frame's start began with, which it
 * holds from here (`atStart`): a frame that runs takes each in place, so
 * one that fails later starts afresh only on a build pushed after that.
 */
export const afterStartOn = (
  state: PageState,
  now: number | undefined,
  startedAt: number | undefined,
  {
    built,
    atStart,
  }: { built: DraftTold | undefined; atStart: DraftTold | undefined }
): {
  startedAt: number | undefined;
  atStart: DraftTold | undefined;
  afresh: boolean;
} => {
  const held =
    state.status === "running" ||
    state.status === "fixing" ||
    state.status === "behind"
      ? built
      : atStart;
  const next = afterStart(state, now, startedAt, anotherBuild(built, held));
  return { ...next, atStart: next.afresh ? built : held };
};
