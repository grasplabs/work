import { stephen } from "@grasp-os/souls/design";
import { filledMark } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";
import { colors } from "@grasp-os/ui/lib/tokens.stylex";

import { orbColours, stephensPalette } from "./palette.ts";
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

/** Stephen's head: wider than high, and softly round. */
const HEAD =
  "M12 2.2C19 2.2 24 6.6 24 12.3C24 18.4 19 21.8 12 21.8C5 21.8 0 18.4 0 12.3C0 6.6 5 2.2 12 2.2Z";

/**
 * An agent's head at token size, with Stephen's form. Damsko scopes each
 * gradient to its SVG. It says its palette (`data-orb`), so the pill it
 * stands in takes its colour (styles.css), in the box too, where Damsko
 * draws the pill.
 */
const makeMiniOrb = (palette: AgentPalette): IconData => {
  const [light, middle, deep] =
    palette === stephensPalette
      ? ([stephen.colours[1], stephen.colours[2], stephen.colours[3]] as const)
      : ([
          `color-mix(in oklab, ${orbColours[palette]}, #fff 45%)`,
          orbColours[palette],
          `color-mix(in oklab, ${orbColours[palette]}, ${colors.brandInk} 30%)`,
        ] as const);
  const eye = {
    y: "9.4",
    width: "3.8",
    height: "5.4",
    rx: "1.9",
    fill: colors.primaryForegroundOnColor,
  };
  return filledMark([
    [
      "linearGradient",
      {
        x1: "17",
        y1: "2",
        x2: "7",
        y2: "22",
        stops: `0 ${light};0.5 ${middle};1 ${deep}`,
      },
    ],
    ["path", { d: HEAD, fill: orbColours[palette], "data-orb": palette }],
    ["path", { d: HEAD, fill: "url(#gradient)" }],
    ["rect", { x: "5.6", ...eye }],
    ["rect", { x: "14.6", ...eye }],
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
