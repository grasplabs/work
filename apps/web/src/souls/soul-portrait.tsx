import { portraitOf, silver } from "@grasp-os/souls/design";
import type { HeadDesign, LookName } from "@grasp-os/souls/design";
import { duration, media } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { usePlain } from "./drawing.ts";
import { PlainHead } from "./plain-head.tsx";
import { SoulFigure } from "./soul-figure.tsx";
import { useSeed } from "./soul-head.tsx";

// A Soul by its head alone, in a circle in its own colours, which what grows
// on it comes out of. It is as wide as the box it is put in, and lives there as
// one of many (life.ts). It breathes all the time, each at its own pace, and
// leans out a little to who points at it: both move the picture there is, and
// draw none.

const share = (of: number): string => `${(of * 100).toFixed(2)}%`;

const breathe = stylex.keyframes({
  from: { transform: "scale(1)" },
  to: { transform: "scale(1.012, 1.027)" },
});

const styles = stylex.create({
  circle: (light: string, middle: string) => ({
    position: "relative",
    display: "block",
    width: "100%",
    aspectRatio: "1",
    borderRadius: "50%",
    backgroundImage: `linear-gradient(172deg, ${light}, ${middle})`,
    pointerEvents: "none",
  }),
  head: (side: string, left: string, top: string) => ({
    position: "absolute",
    width: side,
    aspectRatio: "1",
    insetInlineStart: left,
    insetBlockStart: top,
  }),
  // From its chin.
  alive: {
    transformOrigin: "50% 100%",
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
});

/** The plain head stands in for each (plain-head.tsx). */
const plainly = { side: 0.62, low: 0 };

export const SoulPortrait = ({
  design,
  asleep = false,
}: {
  design: HeadDesign<LookName>;
  /** It is paused, or not there yet: without its colours, its eyes shut. */
  asleep?: boolean;
}) => {
  const seed = useSeed();
  const plain = usePlain();
  const { side, low } = plain ? plainly : portraitOf(design);
  const [light, middle] = asleep ? silver : design.colours;
  return (
    <span aria-hidden="true" {...stylex.props(styles.circle(light, middle))}>
      <span
        {...stylex.props(
          styles.head(
            share(side),
            share((1 - side) / 2),
            share((1 - side) / 2 - low)
          ),
          !asleep && styles.alive,
          !asleep && styles.pace(1.9 + (seed % 7) * 0.12, seed % 5)
        )}
      >
        {plain ? (
          <PlainHead asleep={asleep} colours={design.colours} />
        ) : (
          <SoulFigure
            asleep={asleep}
            calm
            design={design}
            ground="none"
            size="fill"
          />
        )}
      </span>
    </span>
  );
};
