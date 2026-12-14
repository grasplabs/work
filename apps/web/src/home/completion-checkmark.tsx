import { CheckIcon, Icon } from "@grasp-os/ui/lib/icons";
import { colors, duration, radius, size } from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars, motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

// Home's mark for something finished: a settled card's head and the clear
// day. A solid disc in the page's own ink with
// Damsko's check knocked out of it: calm (no second green), and a filled
// shape says "finished" before the eye finds the check, where an outline
// circle reads as a control. Coming in, it grows from a little smaller and
// fades in once on Damsko's `swap`; under reduced motion it simply appears.

const drawIn = stylex.keyframes({
  from: { opacity: 0, transform: "scale(0.8)" },
  to: { opacity: 1, transform: "none" },
});

const styles = stylex.create({
  mark: {
    display: "inline-flex",
    alignItems: "center",
    justifyContent: "center",
    flexShrink: 0,
    borderRadius: radius.circle,
    backgroundColor: colors.foreground,
    color: colors.background,
    animationName: drawIn,
    animationDuration: motionVars.swap,
    animationTimingFunction: duration.ease,
  },
  // The check a little over half the disc, a firmer stroke than the page's icons.
  disc: {
    width: size.iconDefault,
    height: size.iconDefault,
    [iconVars.size]: `calc(${size.iconDefault} * 0.6)`,
    [iconVars.stroke]: "2.5",
  },
});

/** Something finished: Damsko's check knocked out of an ink disc, at 20px. */
export const CompletionCheckmark = ({
  label,
}: {
  /** What it means, when no words beside it say so. */
  label?: string;
}) => (
  <span {...stylex.props(styles.mark, styles.disc)}>
    <Icon icon={CheckIcon} label={label} />
  </span>
);
