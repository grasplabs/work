import type { PreviewBundle } from "@grasp-os/shared/previews";

import type { CoreConnection } from "../core/core-connection.ts";

// An App's preview, opened before its frame asks. The builder's workspace
// knows which App it previews as soon as its route is entered, while its
// frame starts only once the page has drawn and read the draft and who
// uses the App. So the route asks core for the preview then, over the
// tab's connection (`openPreviewEarly`), and the frame that runs that
// preview next takes core's answer (`takeEarlyOpen`) in place of asking
// for it itself: the open runs beside the first render and those reads,
// never after them. It is the same call on the same connection the frame
// would make, checked by core the same way: only one who builds the App,
// while it isn't archived, gets it.
//
// A tab shows one workspace at a time, so it keeps one open begun early,
// the last. An answer nobody takes in time goes unused: a frame that
// starts later opens afresh, so it never runs on a token close to its end.
// One that failed goes unused too, and the frame asks itself, hearing
// core's own answer.

/** What a preview opens: the draft as it is, its checkpoint `point`, or the App's `version`. */
export interface PreviewOpening {
  app: string;
  point?: number;
  version?: number;
}

/** How long an open begun early waits to be taken; a frame after it opens afresh. */
const takenWithinMs = 30_000;

/**
 * The last open begun early on a connection: what it opens, when it
 * began, and core's answer (none for a failure) until a frame takes it.
 */
interface Early {
  key: string;
  at: number;
  bundle: Promise<PreviewBundle | undefined> | undefined;
}

/** The last open begun early on each of the tab's connections. */
const begun = new WeakMap<CoreConnection, Early>();

/** What an opening names: the App, and the checkpoint or version shown, if one. */
const keyOf = ({ app, point, version }: PreviewOpening): string =>
  JSON.stringify([app, point ?? null, version ?? null]);

/**
 * Asks core over the tab's connection `core` for the preview `opening`
 * names, for the frame that runs it next to take (`takeEarlyOpen`), in
 * place of the one begun before. With `unlessLast`, only when the last
 * one begun was of another opening: a workspace that stays (another of
 * its views) opens nothing again.
 */
export const openPreviewEarly = (
  core: CoreConnection,
  opening: PreviewOpening,
  { unlessLast = false, now = performance.now() } = {}
): void => {
  const key = keyOf(opening);
  if (unlessLast && begun.get(core)?.key === key) {
    return;
  }
  const bundle = (async (): Promise<PreviewBundle | undefined> => {
    try {
      const { apps } = await core.session();
      return await apps.preview.open(
        opening.app,
        opening.point,
        opening.version
      );
    } catch {
      // The frame's to hear, by asking itself.
      return undefined;
    }
  })();
  begun.set(core, { key, at: now, bundle });
};

/**
 * Core's answer to the open of `opening` begun early on `core`, if one
 * was begun less than `takenWithinMs` ago and answered: once, then no one
 * else takes it. None otherwise, for the frame to open afresh.
 */
export const takeEarlyOpen = async (
  core: CoreConnection,
  opening: PreviewOpening,
  now: number = performance.now()
): Promise<PreviewBundle | undefined> => {
  const early = begun.get(core);
  if (early?.key !== keyOf(opening)) {
    return undefined;
  }
  const { bundle } = early;
  // Taken: what it began stays named, so a workspace that stays opens
  // nothing again (`unlessLast`), but no one else takes its answer.
  early.bundle = undefined;
  return now - early.at < takenWithinMs ? await bundle : undefined;
};
