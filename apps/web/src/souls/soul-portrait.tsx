import { bustOf, silver } from "@grasp-os/souls/design";
import type { HeadDesign, LookName } from "@grasp-os/souls/design";
import { duration, media } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { usePlain } from "./drawing.ts";
import { PlainHead } from "./plain-head.tsx";
import { SoulFigure } from "./soul-figure.tsx";
import { useSeed } from "./soul-head.tsx";

// A Soul in a round portrait in its own colours, which its head comes out of.
// It is as wide as the box it is put in, and lives there as one of many
// (life.ts). It breathes all the time, each at its own pace, and leans out a
// little to who points at it: both move the picture there is, and draw none.

/** So much of the circle's width there is over it for a head, whatever grows on it, also while it leans out. */
const ROOM = 0.5;
/** Over the middle of the circle nothing is cut from here up: so far down its sides are nearly upright. */
const OPEN = 0.245;
/** From the top of that room, as a share of both together. */
const share = (of: number): string =>
  `${(((ROOM + of) / (1 + ROOM)) * 100).toFixed(2)}%`;

const breathe = stylex.keyframes({
  from: { transform: "scale(1)" },
  to: { transform: "scale(1.008, 1.024)" },
});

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
    pointerEvents: "none",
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
  // From where it stands, out of sight under its circle.
  alive: {
    transformOrigin: "50% 90%",
    translate: {
      default: null,
      [stylex.when.ancestor(":hover")]: {
        default: null,
        [media.hover]: { default: "0 -2%", [media.reducedMotion]: null },
      },
      [stylex.when.ancestor(":focus-visible")]: {
        default: "0 -2%",
        [media.reducedMotion]: null,
      },
    },
    scale: {
      default: null,
      [stylex.when.ancestor(":hover")]: {
        default: null,
        [media.hover]: { default: "1.04", [media.reducedMotion]: null },
      },
      [stylex.when.ancestor(":focus-visible")]: {
        default: "1.04",
        [media.reducedMotion]: null,
      },
    },
    transitionProperty: "translate, scale",
    transitionDuration: duration.open,
    transitionTimingFunction: duration.ease,
    animationName: { default: breathe, [media.reducedMotion]: "none" },
    animationDirection: "alternate",
    animationIterationCount: "infinite",
    animationTimingFunction: duration.easeInOut,
  },
  /** One breath in takes so many seconds, and so many are over as it comes. */
  pace: (long: number, over: number) => ({
    animationDuration: `${long}s`,
    animationDelay: `-${over}s`,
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
  const seed = useSeed();
  return (
    <span aria-hidden="true" {...stylex.props(styles.circle(light, middle))}>
      <span {...stylex.props(styles.cut)}>
        {usePlain() ? (
          <span {...stylex.props(styles.plain)}>
            <PlainHead asleep={asleep} colours={design.colours} />
          </span>
        ) : (
          <span
            {...stylex.props(
              styles.figure(side, over),
              !asleep && styles.alive,
              !asleep && styles.pace(1.9 + (seed % 7) * 0.12, seed % 5)
            )}
          >
            <SoulFigure asleep={asleep} calm design={design} size="fill" />
          </span>
        )}
      </span>
    </span>
  );
};
