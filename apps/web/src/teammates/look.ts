import type { Hue, Shape } from "@grasp-os/shared/teammates";

export type { Hue as Colour, Shape } from "@grasp-os/shared/teammates";

// What a teammate looks like and what its eyes show, everywhere it is drawn.

/** The eight silhouettes a teammate can have. */
export const shapes: readonly Shape[] = [
  "orb",
  "oval",
  "squircle",
  "pill",
  "triangle",
  "hex",
  "cloud",
  "drop",
];

/** The ten colours it can be drawn in. */
export const colours: readonly Hue[] = [
  "espresso",
  "coral",
  "tangerine",
  "amber",
  "leaf",
  "mint",
  "cobalt",
  "violet",
  "rose",
  "slate",
];

export interface Look {
  shape: Shape;
  hue: Hue;
}

/** What it is doing, which its eyes show and the words beside it always say too. */
export type Mood = "happy" | "needs_yes" | "paused" | "watching" | "working";
