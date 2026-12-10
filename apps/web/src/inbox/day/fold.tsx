import { size, space, duration } from "@grasp-os/ui/lib/tokens.stylex";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import type { StyleXStyles } from "@stylexjs/stylex";
import { useState } from "react";
import type { AnimationEvent, KeyboardEventHandler, ReactNode } from "react";

// The day's motion, on Damsko's motion foundation: what opens grows to its
// height with `ui` and fades in, what closes shrinks with `leave` (always
// faster), on the one ease. Under reduced motion `motionVars` are 0s, so a
// part is simply there and simply gone, its change of state kept.

const grow = stylex.keyframes({
  from: { gridTemplateRows: "0fr", opacity: 0 },
  to: { gridTemplateRows: "1fr", opacity: 1 },
});

const shrink = stylex.keyframes({
  from: { gridTemplateRows: "1fr", opacity: 1 },
  to: { gridTemplateRows: "0fr", opacity: 0 },
});

/** Coming in: a little below its place, a soft blur clearing as it rises. */
const riseIn = stylex.keyframes({
  from: {
    opacity: 0,
    transform: `translateY(${space["2"]})`,
    filter: size.swapBlur,
  },
  to: { opacity: 1, transform: "none", filter: "none" },
});

/** Coming in where nothing may move: a fade only. */
const fadeIn = stylex.keyframes({ from: { opacity: 0 }, to: { opacity: 1 } });

const styles = stylex.create({
  // A one-row grid grows its row from nothing to the content's height:
  // the height animates without anyone measuring it.
  fold: { display: "grid", gridTemplateRows: "1fr", minWidth: 0 },
  entering: {
    animationName: grow,
    animationDuration: motionVars.ui,
    animationTimingFunction: duration.ease,
    animationFillMode: "both",
  },
  leaving: {
    animationName: shrink,
    animationDuration: motionVars.leave,
    animationTimingFunction: duration.ease,
    animationFillMode: "both",
  },
  inner: { minHeight: 0, minWidth: 0 },
  // Clipped only while it moves, so a focus ring inside stays whole at rest.
  moving: { overflow: "clip" },
});

/** Rising into place on arrival, after `step` beats of Damsko's stagger. */
export const arrival = stylex.create({
  rise: (step: number) => ({
    animationName: riseIn,
    animationDuration: motionVars.open,
    animationTimingFunction: duration.ease,
    animationFillMode: "both",
    animationDelay: `calc(${motionVars.stagger} * ${step})`,
  }),
  // A row coming in with others: no blur, a shorter way, the same beat.
  row: (step: number) => ({
    animationName: riseIn,
    animationDuration: motionVars.ui,
    animationTimingFunction: duration.ease,
    animationFillMode: "both",
    animationDelay: `calc(${motionVars.stagger} * ${step})`,
  }),
  fade: {
    animationName: fadeIn,
    animationDuration: motionVars.ui,
    animationTimingFunction: duration.ease,
    animationFillMode: "both",
  },
});

type Phase = "open" | "entering" | "leaving" | "closed";

/**
 * Something that opens in place and closes again: it grows to its height
 * and fades in with `ui`, shrinks and fades out with `leave`, and is gone
 * from the page once closed. Nothing below it jumps; it moves with it.
 * `appear` grows it on its first showing too.
 */
export const Fold = ({
  open,
  appear = false,
  as: Tag = "div",
  style,
  children,
  onOpened,
  ...rest
}: {
  open: boolean;
  appear?: boolean;
  as?: "div" | "li" | "section";
  style?: StyleXStyles;
  children: ReactNode;
  "aria-label"?: string;
  onKeyDown?: KeyboardEventHandler<HTMLElement>;
  /** Once it stands open at its full height (to bring it into view). */
  onOpened?: (node: HTMLElement) => void;
}) => {
  const still = useReducedMotion();
  const [phase, setPhase] = useState<Phase>(() => {
    if (!open) {
      return "closed";
    }
    return appear ? "entering" : "open";
  });
  // Follows `open`: the change starts here, the animation's end settles it.
  if (open && (phase === "closed" || phase === "leaving")) {
    setPhase(still ? "open" : "entering");
  } else if (!open && (phase === "open" || phase === "entering")) {
    setPhase(still ? "closed" : "leaving");
  }
  if (phase === "closed") {
    return null;
  }
  const settle = (event: AnimationEvent<HTMLElement>) => {
    if (event.target !== event.currentTarget) {
      return;
    }
    if (phase === "entering") {
      onOpened?.(event.currentTarget);
    }
    setPhase((was) => {
      if (was === "entering") {
        return "open";
      }
      return was === "leaving" ? "closed" : was;
    });
  };
  // Under reduced motion it is open at once: it is in view as it comes.
  const placed = (node: HTMLElement | null) => {
    if (node !== null && still && phase === "open") {
      onOpened?.(node);
    }
  };
  return (
    <Tag
      {...rest}
      aria-hidden={phase === "leaving" ? true : undefined}
      inert={phase === "leaving"}
      onAnimationEnd={settle}
      ref={placed}
      {...stylex.props(
        styles.fold,
        phase === "entering" && styles.entering,
        phase === "leaving" && styles.leaving,
        style
      )}
    >
      <div {...stylex.props(styles.inner, phase !== "open" && styles.moving)}>
        {children}
      </div>
    </Tag>
  );
};
