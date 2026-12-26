import type { Hue, Shape } from "@grasp-os/shared/teammates";
import type { Look } from "@grasp-os/souls/design";

import { hashOf } from "../hash.ts";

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

/**
 * The look a Soul gets that nobody picked one for: one of them all, by
 * `seed` (the ID of the chat it is made in, or the key it is made by), so
 * the same in every tab and after a reload.
 */
export const lookFrom = (seed: string): Look => {
  const hash = hashOf(seed);
  return {
    shape: shapes[Math.floor(hash / colours.length) % shapes.length] ?? "orb",
    hue: colours[hash % colours.length] ?? "leaf",
  };
};

export type { Look } from "@grasp-os/souls/design";
export type { Mood } from "../souls/soul-head.tsx";
