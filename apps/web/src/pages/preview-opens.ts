import type { PreviewBundle } from "@grasp-os/shared/chat";

import type { CoreConnection } from "../core-connection.ts";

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
// An answer nobody takes in time goes unused: a frame that starts later
// opens afresh, so it never runs on a token close to its end. One that
// failed goes unused too, and the frame asks itself, hearing core's own
// answer.

/** What a preview opens: the draft as it is, its checkpoint `point`, or the App's `version`. */
export interface PreviewOpening {
  app: string;
  point?: number;
  version?: number;
}

/** How long an open begun early waits to be taken; a frame after it opens afresh. */
const takenWithinMs = 30_000;

/** An open begun early, and when: core's answer, or none for a failure. */
interface Early {
  at: number;
  bundle: Promise<PreviewBundle | undefined>;
}

/** The opens begun early on each of the tab's connections, by what they open. */
const begun = new WeakMap<CoreConnection, Map<string, Early>>();

/** What an opening names: the App, and the checkpoint or version shown, if one. */
const keyOf = ({ app, point, version }: PreviewOpening): string =>
  JSON.stringify([app, point ?? null, version ?? null]);

/**
 * Asks core over the tab's connection `core` for the preview `opening`
 * names, for the frame that runs it next to take (`takeEarlyOpen`).
 */
export const openPreviewEarly = (
  core: CoreConnection,
  opening: PreviewOpening,
  now: number = performance.now()
): void => {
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
  let opens = begun.get(core);
  if (opens === undefined) {
    opens = new Map();
    begun.set(core, opens);
  }
  opens.set(keyOf(opening), { at: now, bundle });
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
  const opens = begun.get(core);
  const key = keyOf(opening);
  const early = opens?.get(key);
  opens?.delete(key);
  return early !== undefined && now - early.at < takenWithinMs
    ? await early.bundle
    : undefined;
};
