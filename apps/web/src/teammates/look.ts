import type { Hue, Shape } from "@grasp-os/shared/teammates";
import type { Look } from "@grasp-os/souls/design";

export type { Hue as Colour, Shape } from "@grasp-os/shared/teammates";

// What a Soul can look like.

/** The eight shapes: each is a figure of its own (packages/souls). */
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

export type { Look } from "@grasp-os/souls/design";
export type { Mood } from "../souls/soul-head.tsx";

/** The look of a Soul that is being made, from the ID it is made by: the same each time, and nobody has to choose one. */
export const lookFrom = (id: string): Look => {
  let number = 7;
  for (const letter of id) {
    number = (number * 31 + (letter.codePointAt(0) ?? 0)) % 2_147_483_647;
  }
  const [shape = "orb"] = shapes.slice(number % shapes.length);
  const [hue = "cobalt"] = colours.slice(
    Math.floor(number / shapes.length) % colours.length
  );
  return { shape, hue };
};
