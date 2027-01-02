import type { Pose } from "./engine.ts";

// Where Stephen's field rests and how it moves there, on the screens that
// have it. Parts of the window: 0 to 1 across and down.

/** Light falling from the top: a screen that has no place of its own for him. */
export const fromTheTop: Pose = {
  at: [0.5, 0],
  reach: [0.8, 0.42],
  seed: 0,
  tempo: 1,
  strength: 0.42,
};

/**
 * Gathered round the words while a screen opens: close to the middle,
 * brighter and quicker than at rest, so the wait is him getting it ready.
 * From here he moves on to the pose of the screen that opens.
 */
export const gathering: Pose = {
  // The words sit a little under the window's middle, below the header.
  at: [0.5, 0.54],
  reach: [0.3, 0.36],
  seed: 3.3,
  tempo: 1.7,
  strength: 0.62,
};

/**
 * Out of the way: a screen with its own room (the interview's
 * conversation). Nothing of him shows at rest; he stays mounted, so the
 * screen that changes to it changes nothing under it.
 */
export const aside: Pose = {
  at: [0.5, 0],
  reach: [0.5, 0.3],
  seed: 0,
  tempo: 1,
  strength: 0,
};

/** Low beside the words, a screen of the interview that asks something of them. */
export const beside: Pose = {
  at: [0.5, 1],
  reach: [0.9, 0.5],
  seed: 5.6,
  tempo: 0.8,
  strength: 0.4,
};
