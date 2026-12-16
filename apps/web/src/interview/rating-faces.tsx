import { colors, duration, media } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import { faceRotation } from "../agents/orb/engine.ts";
import { stephensPalette } from "../agents/orb/palette.ts";
import type { OrbScene } from "../agents/orb/stage.ts";

export type StephenRating = 1 | 2 | 3 | 4 | 5;

const styles = stylex.create({
  size: (pixels: number) => ({ width: pixels, height: pixels }),
  fill: { width: "100%", height: "100%" },
  face: {
    display: "inline-flex",
    pointerEvents: "none",
    transitionProperty: { default: "filter", [media.reducedMotion]: "none" },
    transitionDuration: duration.hover,
  },
  lit: { filter: `drop-shadow(0 0 0.25rem ${colors.successGlow})` },
});

// Shape his white eyes on the sphere itself so they keep their inset edges,
// glow and foreshortening. His neutral face has Welcome's resting gaze.
const moods = {
  1: { pitch: 0.19, roll: -0.07, bend: -0.084, width: 0.2, height: 0.071 },
  2: { pitch: 0.04, roll: 0.16, bend: -0.021, width: 0.139, height: 0.161 },
  3: { pitch: -0.196, roll: -0.017, bend: 0, width: 0.129, height: 0.276 },
  4: { pitch: -0.12, roll: -0.09, bend: 0.054, width: 0.155, height: 0.168 },
  5: { pitch: -0.19, roll: 0.07, bend: 0.104, width: 0.215, height: 0.071 },
};

const expression = (value: StephenRating): OrbScene => {
  const scene: OrbScene = (parts, _, { hop, wobble }) => {
    const [head] = parts.parts;
    if (head) {
      const mood = moods[value];
      head.rotation = faceRotation(
        mood.pitch + 0.12 * hop,
        mood.roll + 0.08 * wobble,
        -0.19
      );
      head.y += (value === 1 ? -0.08 : 0) + hop * (value === 5 ? 0.11 : 0.05);
      head.ew = mood.width;
      head.eh = mood.height;
      parts.fx.bend = mood.bend;
      parts.fx.shift = value === 1 ? -0.05 : 0;
      parts.fx.asym = value === 2 ? -0.32 : 0;
    }
    return null;
  };
  return scene;
};

export const ratingScenes = {
  1: expression(1),
  2: expression(2),
  3: expression(3),
  4: expression(4),
  5: expression(5),
};

/** Decorative. The rating button supplies its accessible name and pressed state. */
export const StephenRatingFace = ({
  value,
  selected,
  hovered,
  size,
}: {
  value: StephenRating;
  selected: boolean;
  hovered: boolean;
  size: number;
}) => {
  // A fresh nod when picked, even if the pointer is already over him.
  const [cue, setCue] = useState({ selected, hovered, count: 0 });
  if (cue.selected !== selected || cue.hovered !== hovered) {
    const entered = (selected && !cue.selected) || (hovered && !cue.hovered);
    setCue({ selected, hovered, count: cue.count + Number(entered) });
  }
  return (
    <span
      aria-hidden="true"
      {...stylex.props(
        styles.face,
        styles.size(size),
        (selected || hovered) && styles.lit
      )}
    >
      <AgentOrb
        key={value}
        nodOn={String(cue.count)}
        palette={stephensPalette}
        scene={ratingScenes[value]}
        style={styles.fill}
      />
    </span>
  );
};
