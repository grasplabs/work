// A Soul arrives on its own page: the figure that stands there comes in as
// itself, once, followed by a camera. Its shadow, its light and the rings it
// makes on the floor are painted with it; what is behind it and in the air
// round it the stage draws (`Scene`). What it does, feels and how the camera
// goes is its introduction's (engine/film/arrivals).
import { lights } from "#engine/film/poses.js";
import { rehearse } from "#engine/film/rehearse.js";
import { createSoul } from "#engine/film/soul.js";
import type { Feeling, Shot, Soul, Take } from "#engine/film/soul.js";
import { USUAL, roomFor } from "#engine/frame.js";
import { lab, toHex } from "#engine/mix.js";
import { excuse } from "#engine/theatre.js";

import type { LookName } from "./design.ts";
import type { Entrance, Frame } from "./figure.ts";

const { abs, exp, max, min } = Math;

const arrivals: Record<LookName, () => Promise<{ default: Take }>> = {
  bud: async () => await import("#engine/film/arrivals/bud.js"),
  drift: async () => await import("#engine/film/arrivals/drift.js"),
  flare: async () => await import("#engine/film/arrivals/flare.js"),
  kite: async () => await import("#engine/film/arrivals/kite.js"),
  peach: async () => await import("#engine/film/arrivals/peach.js"),
  puff: async () => await import("#engine/film/arrivals/puff.js"),
  reed: async () => await import("#engine/film/arrivals/reed.js"),
  veil: async () => await import("#engine/film/arrivals/veil.js"),
};

/** How much of a feeling the room takes on. */
const airs: Partial<Record<Feeling, number>> = {
  curious: 0.4,
  surprised: 0.5,
  happy: 0.85,
  proud: 0.7,
  shy: 0.25,
  unsure: 0.2,
};

/**
 * What the room feels, `t` seconds in: the same as the Soul, and where that is
 * calm, how curious one is while it takes its shape, and how glad as it greets.
 */
const feelingIn = ({ named }: Take, t: number, its: Feeling): Feeling => {
  if (its !== "calm" || t < 0.3 * named) {
    return its;
  }
  if (t > named - 0.7) {
    return "happy";
  }
  return "curious";
};

/** The light that gives: between the two middle ones of the Soul itself. */
const airOf = (feeling: Feeling): string => {
  const [, one = "#ffffff", other = "#ffffff"] = lights[feeling]?.[0] ?? [];
  const [a, b] = [lab(one), lab(other)];
  return toHex([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2]);
};

/** From 0 to 1 between `a` and `b`, as softly as it gets. */
const rise = (a: number, b: number, t: number): number => {
  const v = min(1, max(0, (t - a) / (b - a)));
  return v ** 3 * (v * (v * 6 - 15) + 10);
};

/**
 * How near the camera goes on this stage, which is low and wide, for how near
 * the introduction says: it comes twice as close, and hardly steps back by
 * itself, as it does so anyway where all of the Soul has to be seen.
 */
const nearer = (zoom: number): number =>
  zoom < 1 ? 1 - (1 - zoom) * 0.3 : max(zoom, min(1.6, 1 + (zoom - 1) * 2));

/** What the stage shows round the Soul, for one frame. */
export interface Scene {
  t: number;
  /** How near the camera is: 1 where it stays. */
  near: number;
  /** How much of it there is over the page's own stage: 1, and 0 once only that is left. */
  on: number;
}
/** The stage it comes in on. */
export interface Stage {
  /**
   * In px: how wide it is, how high its room and what there is over that,
   * where across it the Soul stands, and up to where words stand beside it,
   * if they do.
   */
  size: () => {
    wide: number;
    high: number;
    over: number;
    home: number;
    words: number | undefined;
  };
  /** Shows the first of it: all it takes is there. */
  start: () => void;
  /** The light changes to `colour`, `much` of it. */
  air: (colour: string, much: number, quick: boolean) => void;
  show: (scene: Scene) => void;
  /** It is over. */
  end: () => void;
}

/** It is drawn unseen until so many frames came in time, or, where none ever do, for so many of them: the first of anything is slow. */
const SMOOTH = 4;
const TRIES = 20;
/** For so many ms a frame its double goes ahead of it, before it has begun and after. */
const AHEAD = [5, 0.2] as const;

export const createArrival = (soul: LookName, stage: Stage): Entrance => {
  let take: Take | undefined;
  const load = async () => {
    try {
      const introduction = await arrivals[soul]();
      take = introduction.default;
    } catch {
      // It didn't load: the page doesn't wait for it for long.
    }
  };
  void load();

  let comer: Soul | undefined;
  /** Below 0 it has not begun. */
  let t = -1;
  let smooth = 0;
  let tried = 0;
  let last = 0;
  let felt: Feeling = "calm";
  const shot = { zoom: 1, at: [...USUAL] };
  /** How the camera sees it `now` seconds in. */
  const view = (now: number): Shot => {
    const its = take?.camera?.(now);
    return { ...its, zoom: nearer(its?.zoom ?? 1) };
  };
  // A double nobody sees goes through it first. Then it is known where the camera has to go further back for all of the Soul to be on this stage, and how far.
  let seen: ReturnType<typeof roomFor> | undefined;
  let ahead: ReturnType<typeof rehearse> | undefined;
  let back: ((t: number) => number) | null = null;
  let since = 0;
  let fitted = "";

  const fit = ({ side, more, lens }: Frame) => {
    const { wide, high, over, home, words } = stage.size();
    const key = [side, wide, high, over, home, words].join(" ");
    if (seen === undefined || ahead !== undefined || key === fitted) {
      return;
    }
    if (fitted === "") {
      since = t;
    }
    fitted = key;
    const box = [side * more[0], side * more[1]] as const;
    // Where the picture begins on the stage: its square stands on the stage's lower edge.
    const left = home - box[0] / 2;
    const top = over + high - side / 2 - box[1] / 2;
    const [from, under, edge] =
      words === undefined ? [8, over + 4, 8] : [words + 14, over + 16, 10];
    back = seen.back({
      view,
      cameraFor: (aspect, how) => lens(1, { ...how, more }),
      box,
      edge: [
        max(4, from - left),
        under - top,
        min(box[0] - 4, wide - edge - left),
      ],
    });
  };
  /** Its double goes on for so many ms. */
  const goAhead = (milliseconds: number) => {
    if (ahead?.(milliseconds) === false) {
      ahead = undefined;
    }
  };
  /** Before it has begun: whether it does now. */
  const waits = (): boolean => {
    excuse();
    goAhead(AHEAD[0]);
    const now = performance.now();
    const gap = now - last;
    last = now;
    smooth += gap < 30 ? 1 : 0;
    // The longer they take, the fewer it waits for.
    tried += min(5, max(1, gap / 100));
    return smooth >= SMOOTH || tried > TRIES;
  };
  const follow = (seconds: number, seenNow: Shot | undefined) => {
    // It is eased, so that even its end is never seen: it has to know a little sooner than it is needed.
    const further =
      back === null ? 1 : 1 + (back(t + 0.09) - 1) * rise(0, 0.8, t - since);
    const zoom = (seenNow?.zoom ?? 1) * further;
    const q = 1 - exp(-seconds * 11);
    shot.zoom += (zoom - shot.zoom) * q;
    for (const [i, usual] of USUAL.entries()) {
      const to = seenNow?.at?.[i] ?? usual;
      const at = shot.at[i] ?? usual;
      shot.at[i] = at + (to - at) * q;
    }
  };
  /** Whether the camera is where it stays. */
  const home = () =>
    abs(shot.zoom - 1) < 0.0006 &&
    USUAL.every((usual, i) => abs((shot.at[i] ?? usual) - usual) < 0.0006);

  return {
    begin: (frame) => {
      if (take === undefined) {
        return null;
      }
      const made = createSoul(frame.name, { seed: 7 });
      made.play(take);
      comer = made;
      seen = roomFor(frame.name, take.long);
      ahead = rehearse(frame.name, take, seen.watch);
      last = performance.now();
      return made;
    },
    step: (seconds, frame) => {
      if (take === undefined || comer === undefined) {
        return 0;
      }
      if (t < 0) {
        if (!waits()) {
          return 0;
        }
        t = 0;
        stage.start();
      }
      goAhead(AHEAD[1]);
      fit(frame);
      t += seconds;
      const { playing } = comer;
      const feeling = feelingIn(take, t, comer.feeling);
      if (feeling !== felt) {
        felt = feeling;
        stage.air(airOf(felt), airs[felt] ?? 0, felt === "surprised");
      }
      follow(seconds, playing === null ? undefined : view(t));
      stage.show({
        t,
        near: shot.zoom,
        on: 1 - rise(take.long - 1.2, take.long, t),
      });
      if (playing === null && home()) {
        stage.end();
        return null;
      }
      return seconds;
    },
    shot: () => shot,
    over: () => stage.size().over,
  };
};
