import { filledMark } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors } from "@grasp-os/ui/lib/tokens.stylex";

import { orbColours } from "./palette.ts";
import type { AgentPalette } from "./palette.ts";

/**
 * An agent in a list, as a line icon: the Orb with two eyes, smiling (the
 * Orb kit's Smiling outline, its two paths on the 24 grid). Grasp's own
 * drawing, not Damsko's: drawn by Damsko's `Icon` as any drawing is, at its
 * holder's size and stroke.
 */
export const orbIcon: IconData = [
  [
    "path",
    {
      d: "M12 2a10 10 0 1 1 0 20a10 10 0 1 1 0-20Z",
      strokeLinejoin: "round",
      key: "0",
    },
  ],
  [
    "path",
    {
      d: "M6.5 12.37C6.39 10.07 9.23 9.63 9.83 11.85M12.94 11.35C12.83 9.05 15.67 8.61 16.27 10.83",
      strokeLinecap: "round",
      strokeLinejoin: "round",
      key: "1",
    },
  ],
];

/**
 * The card's Orb at token size. Damsko scopes each gradient to its SVG. It
 * says its palette (`data-orb`), so the pill it stands in takes its colour
 * (styles.css), in the box too, where Damsko draws the pill.
 */
const makeMiniOrb = (palette: AgentPalette): IconData => {
  const colour = orbColours[palette];
  return filledMark([
    [
      "linearGradient",
      {
        x1: "8",
        y1: "0",
        x2: "16",
        y2: "24",
        stops: `0 ${colors.primaryForegroundOnColor};0.36 ${colour};0.58 ${colour};1 ${colors.brandInk}`,
      },
    ],
    [
      "circle",
      { cx: "12", cy: "12", r: "12", fill: colour, "data-orb": palette },
    ],
    [
      "circle",
      {
        cx: "12",
        cy: "12",
        r: "12",
        fill: "url(#gradient)",
        fillOpacity: "0.32",
      },
    ],
    [
      "rect",
      {
        x: "7",
        y: "7",
        width: "3.5",
        height: "9",
        rx: "1.75",
        fill: colors.primaryForegroundOnColor,
      },
    ],
    [
      "rect",
      {
        x: "13.5",
        y: "7",
        width: "3.5",
        height: "9",
        rx: "1.75",
        fill: colors.primaryForegroundOnColor,
      },
    ],
  ]);
};

const miniOrbs: Record<AgentPalette, IconData> = {
  evergreen: makeMiniOrb("evergreen"),
  meadow: makeMiniOrb("meadow"),
  ember: makeMiniOrb("ember"),
  amber: makeMiniOrb("amber"),
  ocean: makeMiniOrb("ocean"),
  moon: makeMiniOrb("moon"),
  dusk: makeMiniOrb("dusk"),
  sage: makeMiniOrb("sage"),
  clay: makeMiniOrb("clay"),
};

export const miniOrbIcon = (palette: AgentPalette): IconData =>
  miniOrbs[palette];
