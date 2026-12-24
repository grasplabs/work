import type { Hue, Shape } from "@grasp-os/shared/teammates";

export type { Hue as Colour, Shape } from "@grasp-os/shared/teammates";

// What a Soul can look like.

/** The eight shapes to choose from: each is a figure of its own (packages/souls). */
export const shapes = [
  "orb",
  "oval",
  "squircle",
  "pill",
  "triangle",
  "hex",
  "cloud",
  "drop",
] as const satisfies readonly Shape[];
export type DrawnShape = (typeof shapes)[number];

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

export type { Look } from "@grasp-os/souls/design";
export type { Mood } from "../souls/soul-head.tsx";
