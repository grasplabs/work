import type { Hue, Shape } from "@grasp-os/shared/teammates";

// Which Soul a stored look is: its shape picks the figure, its hue the
// colours.

export interface Look {
  shape: Shape;
  hue: Hue;
}

/** The Souls a look can pick, by the name of their figure (engine/film/souls). */
export type LookName =
  | "bud"
  | "drift"
  | "flare"
  | "kite"
  | "peach"
  | "puff"
  | "reed"
  | "veil";
/** Those also shown by their head alone. */
export type HeadName = LookName | "cairn";
/** All there are. */
export type SoulName = HeadName | "sol";
/** What a Soul is drawn as: whose shape it has, and its colours. */
export interface SoulDesign {
  soul: SoulName;
  /** From its light to its shade. */
  colours: readonly [string, string, string, string];
}

const souls = {
  orb: "peach",
  oval: "veil",
  squircle: "kite",
  pill: "reed",
  triangle: "flare",
  hex: "drift",
  cloud: "puff",
  drop: "bud",
  // Not drawn here yet: the nearest there is stands in.
  mountain: "puff",
  egg: "peach",
  square: "kite",
} as const satisfies Record<Shape, LookName>;

/** Each hue from its light to its shade. */
const palettes: Record<Hue, SoulDesign["colours"]> = {
  espresso: ["#fff9ce", "#8baaff", "#8c6df8", "#6d59c5"],
  coral: ["#fff8aa", "#ffae70", "#ff6d8b", "#bd54df"],
  tangerine: ["#fffbb5", "#ffbf85", "#f57b9e", "#903eab"],
  amber: ["#fff4c9", "#ffc188", "#e78dcc", "#6d59c5"],
  leaf: ["#fcffaf", "#99f59a", "#2dc6af", "#2c9ffd"],
  mint: ["#fff7bd", "#96fbd6", "#1cbec3", "#294bb4"],
  cobalt: ["#befff9", "#76dfff", "#8798fe", "#6741d2"],
  violet: ["#fff2e4", "#d9ceff", "#9b7cf6", "#573dd0"],
  rose: ["#ffeccf", "#ffb3cb", "#cf84fb", "#8b81f4"],
  slate: ["#fff9c9", "#a3e6ce", "#61d9eb", "#6d59c5"],
};

/**
 * The one deep colour of each hue: a fill that white words are read on, in
 * the light and in the dark. Set by hand, as the shades of several figures
 * are next to the same: here each is plainly its own.
 */
const deeps: Record<Hue, string> = {
  espresso: "oklch(0.49 0.19 285)",
  coral: "oklch(0.55 0.2 20)",
  tangerine: "oklch(0.55 0.155 42)",
  amber: "oklch(0.55 0.116 70)",
  leaf: "oklch(0.52 0.125 153)",
  mint: "oklch(0.53 0.125 240)",
  cobalt: "oklch(0.52 0.2 265)",
  violet: "oklch(0.52 0.21 302)",
  rose: "oklch(0.54 0.21 345)",
  slate: "oklch(0.5 0.085 200)",
};

/**
 * Where a figure's head goes in its box: its size and how far its middle is
 * off, as shares of the box. Measured on the heads as they are drawn at rest,
 * so that all read equally big: each covers as much as a square of 0.8 of the
 * box. Its face is in the middle, whatever grows on its head, the tip of
 * which may go a little over the box, as its light does. `bare`: the head
 * without that, how wide and how high it is, and how far down its middle.
 */
const places: Record<
  HeadName,
  {
    size: number;
    x: number;
    y: number;
    bare: { wide: number; high: number; y: number };
  }
> = {
  bud: {
    size: 0.577,
    x: -0.001,
    y: -0.222,
    bare: { wide: 0.6, high: 0.55, y: 0.04 },
  },
  cairn: {
    size: 0.895,
    x: -0.025,
    y: 0,
    bare: { wide: 0.96, high: 0.79, y: 0 },
  },
  drift: {
    size: 0.753,
    x: -0.08,
    y: -0.003,
    bare: { wide: 0.96, high: 0.56, y: -0.01 },
  },
  flare: {
    size: 0.695,
    x: -0.004,
    y: -0.119,
    bare: { wide: 0.67, high: 0.7, y: 0.06 },
  },
  kite: {
    size: 0.898,
    x: -0.013,
    y: -0.065,
    bare: { wide: 0.91, high: 0.78, y: -0.04 },
  },
  peach: {
    size: 0.745,
    x: -0.008,
    y: -0.13,
    bare: { wide: 0.76, high: 0.66, y: 0.08 },
  },
  puff: {
    size: 0.728,
    x: -0.108,
    y: -0.028,
    bare: { wide: 0.96, high: 0.62, y: 0 },
  },
  reed: {
    size: 0.898,
    x: -0.003,
    y: -0.012,
    bare: { wide: 0.8, high: 0.96, y: -0.02 },
  },
  veil: {
    size: 0.843,
    x: -0.008,
    y: -0.094,
    bare: { wide: 0.84, high: 0.78, y: -0.03 },
  },
};

/**
 * How a figure stands in its square, as shares of that: how wide it is with
 * its arms beside it, how far the middle of that is off to the right, and how
 * wide the floor it takes up is.
 */
const bodies: Record<SoulName, { wide: number; off: number; floor: number }> = {
  bud: { wide: 0.604, off: 0.009, floor: 0.62 },
  cairn: { wide: 0.792, off: 0, floor: 0.5 },
  drift: { wide: 0.681, off: 0, floor: 0.47 },
  flare: { wide: 0.704, off: 0.058, floor: 0.46 },
  kite: { wide: 0.699, off: 0, floor: 0.36 },
  peach: { wide: 0.656, off: 0, floor: 0.41 },
  puff: { wide: 0.794, off: 0, floor: 0.74 },
  reed: { wide: 0.351, off: 0, floor: 0.24 },
  sol: { wide: 0.772, off: 0, floor: 0.57 },
  veil: { wide: 0.564, off: -0.029, floor: 0.36 },
};
export const bodyOf = ({ soul }: SoulDesign) => bodies[soul];

/**
 * How a head stands by itself in a round portrait, as shares of the circle's
 * width: the side of its square, and how far under the middle of that the head
 * has its own, without what grows on it. Measured, so that all read equally
 * big, and each is in the middle of its circle.
 */
const portraits: Record<LookName, { side: number; low: number }> = {
  bud: { side: 0.65, low: 0.068 },
  drift: { side: 0.63, low: 0 },
  flare: { side: 0.67, low: 0.074 },
  kite: { side: 0.72, low: 0.018 },
  peach: { side: 0.69, low: 0.072 },
  puff: { side: 0.62, low: -0.015 },
  reed: { side: 0.7, low: 0 },
  veil: { side: 0.7, low: 0.014 },
};
export const portraitOf = ({ soul }: HeadDesign<LookName>) => portraits[soul];

/** A Soul whose head also stands by itself. */
export interface HeadDesign<
  Name extends HeadName = HeadName,
> extends SoulDesign {
  soul: Name;
  /** What its stills are kept under. */
  name: string;
  /** Its deep colour: what the person says to it, and Send, in its chat. */
  deep: string;
  head: (typeof places)[HeadName];
}

/** Stephen, the one Soul everyone has. */
export const stephen: HeadDesign = {
  name: "stephen",
  soul: "cairn",
  colours: ["#e2ffff", "#90e0f7", "#6b7bfc", "#5237c7"],
  deep: "oklch(0.52 0.21 275)",
  head: places.cairn,
};

/** One that isn't made yet: white, as it has no look of its own. */
export const unmade: SoulDesign = {
  soul: "sol",
  colours: ["#ffffff", "#f4f5f7", "#e3e5ea", "#c9ccd5"],
};

/** A design as the engine's own scenes take it. */
export const worn = ({ soul, colours }: SoulDesign) => ({
  soul,
  palette: colours,
});

/** The colours of one that is asleep, whoever it is. */
export const silver: SoulDesign["colours"] = [
  "#e4e7ed",
  "#dcdfe6",
  "#b6bac3",
  "#888d99",
];

const designs = new Map<string, HeadDesign<LookName>>();

/** The one design of a look, the same object each time. */
export const designOf = ({ shape, hue }: Look): HeadDesign<LookName> => {
  const name = `${shape}-${hue}`;
  const soul = souls[shape];
  const design = designs.get(name) ?? {
    name,
    soul,
    colours: palettes[hue],
    deep: deeps[hue],
    head: places[soul],
  };
  designs.set(name, design);
  return design;
};
