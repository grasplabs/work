import { bustOf, silver } from "@grasp-os/souls/design";
import type { HeadDesign, LookName } from "@grasp-os/souls/design";
import * as stylex from "@stylexjs/stylex";

import { usePlain } from "./drawing.ts";
import { PlainHead } from "./plain-head.tsx";
import { SoulFigure } from "./soul-figure.tsx";

// A Soul in a round portrait in its own colours, which its head comes out of.
// It is as wide as the box it is put in, and answers who points at it.

/** So much of the circle's width there is over it for a head, whatever grows on it. */
const ROOM = 0.3;
/** Over the middle of the circle nothing is cut from here up: so far down its sides are nearly upright. */
const OPEN = 0.245;
/** From the top of that room, as a share of both together. */
const share = (of: number): string =>
  `${(((ROOM + of) / (1 + ROOM)) * 100).toFixed(2)}%`;

const styles = stylex.create({
  circle: (light: string, middle: string) => ({
    position: "relative",
    display: "block",
    width: "100%",
    aspectRatio: "1",
    borderRadius: "50%",
    backgroundImage: `linear-gradient(172deg, ${light}, ${middle})`,
  }),
  // All that is in the circle, and what comes out at its top but not at its sides.
  cut: {
    position: "absolute",
    insetInline: 0,
    insetBlockStart: `${-ROOM * 100}%`,
    insetBlockEnd: 0,
    overflow: "hidden",
    maskImage: `radial-gradient(circle closest-side at 50% ${share(0.5)}, #000 calc(100% - 1px), transparent), linear-gradient(90deg, transparent 7%, #000 15%, #000 85%, transparent 93%)`,
    maskSize: `100% 100%, 100% ${share(OPEN)}`,
    maskRepeat: "no-repeat",
  },
  figure: (side: number, over: number) => ({
    position: "absolute",
    width: `${side * 100}%`,
    aspectRatio: "1",
    insetInlineStart: `${(1 - side) * 50}%`,
    insetBlockStart: share(-over),
  }),
  plain: {
    position: "absolute",
    insetInline: "14%",
    insetBlockStart: share(-0.12),
    aspectRatio: "1",
  },
});

export const SoulPortrait = ({
  design,
  asleep = false,
}: {
  design: HeadDesign<LookName>;
  /** It is paused, or not there yet: without its colours, its eyes shut. */
  asleep?: boolean;
}) => {
  const { side, over } = bustOf(design);
  const [light, middle] = asleep ? silver : design.colours;
  return (
    <span aria-hidden="true" {...stylex.props(styles.circle(light, middle))}>
      <span {...stylex.props(styles.cut)}>
        {usePlain() ? (
          <span {...stylex.props(styles.plain)}>
            <PlainHead asleep={asleep} colours={design.colours} />
          </span>
        ) : (
          <span {...stylex.props(styles.figure(side, over))}>
            <SoulFigure asleep={asleep} design={design} size="fill" still />
          </span>
        )}
      </span>
    </span>
  );
};
