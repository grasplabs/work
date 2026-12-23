import type { Hue, Shape } from "@grasp-os/shared/teammates";

import type { SoulName } from "./drawing/build.ts";
import type { SoulDesign } from "./drawing/player.ts";

// Which Soul a stored look is: its shape picks the figure, its hue the
// colours.

export interface Look {
  shape: Shape;
  hue: Hue;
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
} as const satisfies Record<Shape, SoulName>;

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
 * Where a figure's head goes in its box: its size and how far its middle is
 * off, as shares of the box. Measured on the heads as they are drawn at rest,
 * so that all read equally big: each covers as much as a square of 0.8 of the
 * box, and none reaches past 0.97 of it.
 */
const places: Record<
  (typeof souls)[Shape],
  { size: number; x: number; y: number }
> = {
  bud: { size: 0.854, x: 0, y: -0.082 },
  drift: { size: 0.97, x: -0.044, y: 0 },
  flare: { size: 0.849, x: 0, y: -0.087 },
  kite: { size: 0.921, x: -0.021, y: 0 },
  peach: { size: 0.787, x: -0.019, y: -0.081 },
  puff: { size: 0.756, x: -0.034, y: -0.026 },
  reed: { size: 0.878, x: 0, y: 0 },
  veil: { size: 0.885, x: -0.022, y: -0.006 },
};

/** Stephen, the one Soul everyone has. */
export const stephen: SoulDesign = {
  soul: "cairn",
  colours: ["#e2ffff", "#90e0f7", "#6b7bfc", "#5237c7"],
};

/** One that isn't made yet: white, as it has no look of its own. */
export const unmade: SoulDesign = {
  soul: "sol",
  colours: ["#ffffff", "#f4f5f7", "#e3e5ea", "#c9ccd5"],
};

export const designOf = ({ shape, hue }: Look) => ({
  soul: souls[shape],
  colours: palettes[hue],
  head: places[souls[shape]],
});
