import { filledMark } from "@grasp-os/ui/lib/icons";
import type { IconData } from "@grasp-os/ui/lib/icons";

import { miniOrbIcon } from "../agents/orb/orb-icon.ts";
import { stephensPalette } from "../agents/orb/palette.ts";
import { bodies } from "./character.stylex.ts";
import { silhouettes } from "./silhouettes.ts";
import type { Teammate } from "./teammates.ts";

// A teammate in a row of the sidebar: its own silhouette and colour as a
// mark at an icon's size, its eyes open or closed. The Chief of Staff is
// Grasp's Orb there too.

const eye = "oklch(0.995 0.004 90)";

const drawn = new Map<string, IconData>();

export const teammateIcon = ({
  chief,
  look: { shape, hue },
  mood,
}: Pick<Teammate, "chief" | "look" | "mood">): IconData => {
  if (chief) {
    return miniOrbIcon(stephensPalette);
  }
  const asleep = mood === "paused";
  const key = `${shape}-${hue}-${String(asleep)}`;
  const { path, eyes } = silhouettes[shape];
  const [x, y] = eyes;
  const tall = asleep ? 6 : 26;
  const mark =
    drawn.get(key) ??
    filledMark([
      [
        "path",
        { d: path, fill: bodies[hue], transform: "scale(0.24)", key: "body" },
      ],
      ...[x - 13, x + 13].map((at): IconData[number] => [
        "rect",
        {
          x: at - 6,
          y: y - tall / 2,
          width: 12,
          height: tall,
          rx: tall === 6 ? 3 : 6,
          fill: eye,
          transform: "scale(0.24)",
          key: String(at),
        },
      ]),
    ]);
  drawn.set(key, mark);
  return mark;
};
