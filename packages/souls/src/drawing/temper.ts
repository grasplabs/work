import type { ActName } from "./acts.ts";
import type { HeadName, SoulName } from "./build.ts";

// How each Soul carries itself: as a head, which acts are its own, which it
// shares, how fast it lives and how long it rests; as a figure, how its arms
// move, how fast it waves, and how much it shows.

interface HeadTemper {
  own: readonly ActName[];
  shared: readonly ActName[];
  tempo: number;
  rest: number;
  beat: number;
  bounce: number;
}

/** How lively, heavy, springy, big and shy its arms move, each 0 to 1. */
export interface ArmTemper {
  energy: number;
  weight: number;
  bounce: number;
  size: number;
  shy: number;
}

interface FigureTemper {
  arms: ArmTemper;
  beat: number;
  strength: number;
}

const head = (
  own: readonly ActName[],
  shared: readonly ActName[],
  tempo: number,
  rest: number,
  more: Partial<Pick<HeadTemper, "beat" | "bounce">> = {}
): HeadTemper => ({ own, shared, tempo, rest, beat: 7.6, bounce: 1, ...more });

const figure = (arms: ArmTemper, beat = 12, strength = 1): FigureTemper => ({
  arms,
  beat,
  strength,
});

const even = figure({
  energy: 0.6,
  weight: 0.4,
  bounce: 0.5,
  size: 0.8,
  shy: 0.2,
});
const lively = figure({
  energy: 0.8,
  weight: 0.3,
  bounce: 0.6,
  size: 0.85,
  shy: 0.1,
});

export const tempers: Record<SoulName, { figure: FigureTemper }> &
  Record<HeadName, { head: HeadTemper }> = {
  cairn: {
    head: head(["stare"], ["stare", "ponder", "doze"], 0.8, 1.3),
    figure: even,
  },
  sol: { figure: even },
  veil: {
    head: head(["inspect"], ["ponder", "inspect", "rock", "aha"], 1.06, 0.6),
    figure: figure(
      { energy: 0.91, weight: 0.28, bounce: 0.83, size: 0.95, shy: 0.04 },
      12.4
    ),
  },
  bud: {
    head: head(["grow", "sway"], ["ponder", "read"], 0.86, 1.1),
    figure: lively,
  },
  flare: {
    head: head(["flicker", "whirl"], ["aha", "rock", "no"], 1.24, 0.35, {
      beat: 9.4,
      bounce: 1.25,
    }),
    figure: lively,
  },
  kite: {
    head: head(["read"], ["read", "inspect", "no"], 1, 0.8),
    figure: lively,
  },
  peach: {
    head: head(["sway"], ["inspect", "ponder", "aha"], 0.92, 0.9, {
      bounce: 0.75,
    }),
    figure: figure(
      { energy: 0.4, weight: 0.38, bounce: 0.34, size: 0.35, shy: 0.97 },
      15,
      0.9
    ),
  },
  puff: {
    head: head(["breathe"], ["doze", "sway", "ponder"], 0.84, 1.2),
    figure: even,
  },
  reed: {
    head: head(["bend", "lookout"], ["read", "ponder"], 1, 0.7),
    figure: even,
  },
  drift: {
    head: head(["swim"], ["doze", "sway", "ponder"], 0.78, 1),
    figure: even,
  },
};
