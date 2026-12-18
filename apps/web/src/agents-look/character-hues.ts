import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { bodies, hueVars } from "./character.stylex.ts";

// The ten colours of a teammate, by name. Each is one hue at four depths, so
// any two stand well together, and a body holds against light and dark
// ground alike: the two darkest rise a step by night.

const ground = `color-mix(in oklab, ${hueVars.body} 15%, ${colors.card})`;

export const hueStyles = stylex.create({
  espresso: {
    [hueVars.body]: bodies.espresso,
    [hueVars.lit]: "light-dark(oklch(0.54 0.065 50), oklch(0.65 0.07 50))",
    [hueVars.ink]: "light-dark(oklch(0.4 0.055 48), oklch(0.84 0.05 55))",
    [hueVars.ground]: ground,
  },
  coral: {
    [hueVars.body]: bodies.coral,
    [hueVars.lit]: "oklch(0.73 0.17 28)",
    [hueVars.ink]: "light-dark(oklch(0.46 0.17 25), oklch(0.82 0.1 25))",
    [hueVars.ground]: ground,
  },
  tangerine: {
    [hueVars.body]: bodies.tangerine,
    [hueVars.lit]: "oklch(0.78 0.16 56)",
    [hueVars.ink]: "light-dark(oklch(0.47 0.135 45), oklch(0.83 0.1 55))",
    [hueVars.ground]: ground,
  },
  amber: {
    [hueVars.body]: bodies.amber,
    [hueVars.lit]: "oklch(0.85 0.145 84)",
    [hueVars.ink]: "light-dark(oklch(0.46 0.1 70), oklch(0.86 0.1 82))",
    [hueVars.ground]: ground,
  },
  leaf: {
    [hueVars.body]: bodies.leaf,
    [hueVars.lit]: "oklch(0.72 0.165 139)",
    [hueVars.ink]: "light-dark(oklch(0.42 0.115 143), oklch(0.83 0.12 142))",
    [hueVars.ground]: ground,
  },
  mint: {
    [hueVars.body]: bodies.mint,
    [hueVars.lit]: "oklch(0.8 0.13 168)",
    [hueVars.ink]: "light-dark(oklch(0.42 0.08 168), oklch(0.84 0.1 168))",
    [hueVars.ground]: ground,
  },
  cobalt: {
    [hueVars.body]: bodies.cobalt,
    [hueVars.lit]: "oklch(0.66 0.17 258)",
    [hueVars.ink]: "light-dark(oklch(0.45 0.18 262), oklch(0.81 0.09 258))",
    [hueVars.ground]: ground,
  },
  violet: {
    [hueVars.body]: bodies.violet,
    [hueVars.lit]: "oklch(0.67 0.17 298)",
    [hueVars.ink]: "light-dark(oklch(0.46 0.18 295), oklch(0.82 0.09 298))",
    [hueVars.ground]: ground,
  },
  rose: {
    [hueVars.body]: bodies.rose,
    [hueVars.lit]: "oklch(0.78 0.14 356)",
    [hueVars.ink]: "light-dark(oklch(0.47 0.155 355), oklch(0.84 0.09 355))",
    [hueVars.ground]: ground,
  },
  slate: {
    [hueVars.body]: bodies.slate,
    [hueVars.lit]: "light-dark(oklch(0.62 0.032 255), oklch(0.71 0.032 255))",
    [hueVars.ink]: "light-dark(oklch(0.42 0.035 255), oklch(0.84 0.025 255))",
    [hueVars.ground]: ground,
  },
});

/** A sample of each colour, for its dot in the creator. */
export const hueFills = stylex.create({
  fill: {
    backgroundImage: `linear-gradient(${hueVars.lit}, ${hueVars.body})`,
  },
});
