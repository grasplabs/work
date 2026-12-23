// How each Soul carries itself: as a head, which acts are its own, which it shares, how fast it lives
// and how long it rests; as a figure, how its arms move, how fast it waves, and how much it shows.
const head = (own, shared, tempo, rest, more) => ({
  own,
  shared,
  tempo,
  rest,
  beat: 7.6,
  bounce: 1,
  ...more,
});
const figure = (
  energy,
  weight,
  bounce,
  size,
  shy,
  beat = 12,
  strength = 1
) => ({ arms: { energy, weight, bounce, size, shy }, beat, strength });
const even = figure(0.6, 0.4, 0.5, 0.8, 0.2);
const lively = figure(0.8, 0.3, 0.6, 0.85, 0.1);

export const tempers = {
  veil: {
    head: head(["inspect"], ["ponder", "inspect", "rock", "aha"], 1.06, 0.6),
    figure: figure(0.91, 0.28, 0.83, 0.95, 0.04, 12.4),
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
    figure: figure(0.4, 0.38, 0.34, 0.35, 0.97, 15, 0.9),
  },
  dew: {
    head: head(["wobble", "drip"], ["ponder", "rock"], 1, 0.7),
    figure: even,
  },
  puff: {
    head: head(["breathe"], ["doze", "sway", "ponder"], 0.84, 1.2),
    figure: even,
  },
  cairn: {
    head: head(["stare"], ["stare", "ponder", "doze"], 0.8, 1.3),
    figure: even,
  },
  reed: {
    head: head(["bend", "lookout"], ["read", "ponder"], 1, 0.7),
    figure: even,
  },
  sol: {
    head: head(["grow"], ["rock", "ponder", "aha"], 0.95, 0.8, { beat: 6.8 }),
    figure: even,
  },
  drift: {
    head: head(["swim"], ["doze", "sway", "ponder"], 0.78, 1),
    figure: even,
  },
};
