import type { Feeling } from "@grasp-os/souls/draw";

// The light Stephen gives in each feeling: the room takes it up (glass.ts),
// and so do the cards and the smileys.

/** Light, bright, full, deep, and a second one beside it. */
export type Light = readonly [
  light: string,
  bright: string,
  full: string,
  deep: string,
  beside: string,
];

export const lights: Record<Feeling, Light> = {
  calm: ["#cfe3ff", "#9ad0ff", "#6f86ff", "#4b3fe0", "#b3a6ff"],
  curious: ["#dcfff4", "#74e9f4", "#4d8bff", "#4a3de2", "#86dcff"],
  surprised: ["#fbe6ff", "#c9beff", "#8f7dff", "#5f40e8", "#f2b4f0"],
  happy: ["#ffe9b4", "#ffb394", "#ee78d2", "#7146ea", "#ff9cb0"],
  proud: ["#fff0ae", "#ffcd77", "#ab88ff", "#583dda", "#ffb279"],
  shy: ["#ffe2ee", "#cac8ff", "#8e8bff", "#5941d0", "#ffb2ce"],
  unsure: ["#dadef4", "#a9b4e8", "#7a80d0", "#483f94", "#b6a8de"],
  angry: ["#ffd0b8", "#ff8a6e", "#e84a78", "#5a1f98", "#ff6d4b"],
  sad: ["#bcd6ea", "#7fa6d6", "#4f6cc4", "#2f3690", "#6f98cc"],
};

/** Red, green and blue, from 0 to 255. */
export type Rgb = readonly [red: number, green: number, blue: number];

/** A colour written as `#rrggbb`. */
export const rgbOf = (hex: string): Rgb => {
  const all = Number.parseInt(hex.slice(1), 16);
  return [Math.floor(all / 65_536), Math.floor(all / 256) % 256, all % 256];
};

/** `much` of the way from one colour to another. */
export const mixed = (from: Rgb, to: Rgb, much: number): Rgb => [
  from[0] + (to[0] - from[0]) * much,
  from[1] + (to[1] - from[1]) * much,
  from[2] + (to[2] - from[2]) * much,
];
