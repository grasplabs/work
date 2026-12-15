import { colors } from "@grasp-os/ui/lib/tokens.stylex";
import { pixel } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

// The backdrops themselves: Damsko has no Backdrop, so their washes stand
// here, mixed from its own colours, in light and in dark. The accent's are
// read where they are drawn, so they follow the theme and the person's
// accent. On a light ground a deep accent (cobalt, violet, rose) is lifted to
// a light's brightness, so its wash glows as mint's does rather than darken
// the page under its words; on a dark one it is the accent's focus ring, the
// same hue already lifted.

const accent = (light: number, dark: number): string =>
  `light-dark(oklch(from ${colors.primary} max(l, 0.74) c h / ${light}%), color-mix(in oklch, ${colors.ring} ${dark}%, transparent))`;

const ink = (light: number, dark: number): string =>
  `light-dark(color-mix(in oklch, ${colors.foreground} ${light}%, transparent), color-mix(in oklch, ${colors.foreground} ${dark}%, transparent))`;

// Horizon's air over its glow: warm on a light ground, cool on a dark one.
const air = "light-dark(oklch(0.92 0.06 75 / 0.6), oklch(0.62 0.1 255 / 0.2))";

// How far one of the dither's densities reaches down from the top.
const reach = (height: number): string =>
  `radial-gradient(115% ${height}% at 50% 0%, #000 70%, transparent 100%)`;

export const washes = stylex.create({
  // Two blooms in the accent, top right and bottom left, each soft to its rim.
  mist: {
    backgroundImage: `radial-gradient(75% 95% at 94% 0%, ${accent(52, 30)} 0%, ${accent(26, 15)} 42%, ${accent(8, 5)} 74%, transparent 100%), radial-gradient(70% 85% at 4% 100%, ${accent(42, 24)} 0%, ${accent(20, 11)} 45%, ${accent(6, 4)} 76%, transparent 100%)`,
  },
  // The accent rising from the foot over a wide curve, the air over it warm or cool.
  horizon: {
    backgroundImage: `radial-gradient(120% 52% at 50% 112%, ${accent(78, 46)} 0%, ${accent(50, 28)} 45%, ${accent(14, 8)} 80%, transparent 100%), radial-gradient(150% 92% at 50% 112%, ${air} 35%, transparent 100%)`,
  },
  // Dots, each in the middle of its cell, fading out on the way to the edges.
  grid: {
    backgroundImage: `radial-gradient(circle, ${ink(34, 34)} 1px, transparent 1.5px)`,
    backgroundSize: "20px 20px",
    backgroundPosition: "center",
    maskImage:
      "radial-gradient(85% 90% at 50% 50%, #000 45%, transparent 100%)",
  },
  // In a thumbnail, so it shows a grid rather than a dot or two.
  gridSmall: { backgroundSize: "8px 8px" },
  // The accent falling from the top through Damsko's pixel, in Bayer's order
  // at four densities: a half of the page covered, then a quarter, an eighth
  // and a sixteenth, each reaching further down than the denser one. Read
  // from the last up: a density's pixels are added to the denser ones, then
  // kept to where that density reaches.
  dither: {
    backgroundImage: `linear-gradient(to bottom, ${accent(85, 48)}, ${accent(22, 15)} 36%)`,
    maskImage: `${reach(88)}, ${pixel.mask}, ${reach(62)}, ${pixel.mask}, ${reach(40)}, ${pixel.mask}, ${reach(22)}, ${pixel.mask}`,
    maskComposite:
      "intersect, add, intersect, add, intersect, add, intersect, add",
    maskSize:
      "100% 100%, 8px 8px, 100% 100%, 8px 8px, 100% 100%, 4px 4px, 100% 100%, 4px 4px",
    maskPosition: "0 0, 0 0, 0 0, 4px 4px, 0 0, 0 0, 0 0, 2px 2px",
  },
});
