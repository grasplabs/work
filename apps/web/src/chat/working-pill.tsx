import { visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

import { useGliding } from "./gliding.ts";

// Grasp at work, as someone typing shows in a chat: three dots in a soft
// round pill, where its answer will stand. The pill widens for what it
// does ("Searching the brain") and draws in again; when the answer comes
// its words take the pill's place.

// Each dot rises and settles in turn, then all rest a moment.
const breathe = stylex.keyframes({
  "0%": { opacity: 0.35, transform: "none" },
  "20%": { opacity: 1, transform: "translateY(-2px)" },
  "45%": { opacity: 0.35, transform: "none" },
  "100%": { opacity: 0.35, transform: "none" },
});
const arrive = stylex.keyframes({
  from: { opacity: 0, transform: `translateY(${space["1"]})` },
  to: { opacity: 1, transform: "none" },
});
const appear = stylex.keyframes({
  from: { opacity: 0, filter: `blur(${space["1"]})` },
  to: { opacity: 1, filter: "none" },
});

const dot = `calc(${space["1"]} + ${space["1"]} / 2)`;

const styles = stylex.create({
  // The pill under the words in an answer, on its own.
  pill: {
    display: "inline-flex",
    alignItems: "center",
    boxSizing: "border-box",
    justifySelf: "start",
    alignSelf: "flex-start",
    maxWidth: "100%",
    minHeight: size.controlDefault,
    paddingInline: space["4"],
    paddingBlock: `calc(${space["1"]} + ${space["1"]} / 2)`,
    overflow: "hidden",
    borderRadius: `calc(${size.controlDefault} / 2)`,
    backgroundColor: colors.accent,
    color: colors.bodyForeground,
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    animationName: { default: arrive, [media.reducedMotion]: "none" },
    animationDuration: duration.mark,
    animationTimingFunction: duration.ease,
    animationFillMode: "backwards",
  },
  // As wide as its words while the pill around it widens, so they are
  // uncovered rather than squeezed, and never wider than the answer.
  inner: {
    display: "inline-flex",
    flexShrink: 0,
    alignItems: "center",
    gap: space["2"],
    width: "max-content",
    maxWidth: `calc(100cqi - 2 * ${space["4"]})`,
    textAlign: "start",
  },
  dots: {
    display: "inline-flex",
    flexShrink: 0,
    alignItems: "center",
    gap: space["1"],
    height: font.textSmLine,
  },
  dot: {
    width: dot,
    height: dot,
    borderRadius: "50%",
    backgroundColor: {
      default: colors.mutedForeground,
      [media.forcedColors]: "CanvasText",
    },
    forcedColorAdjust: "none",
    animationName: { default: breathe, [media.reducedMotion]: "none" },
    animationDuration: "1.2s",
    animationIterationCount: "infinite",
    animationTimingFunction: "ease-in-out",
  },
  second: { animationDelay: "0.14s" },
  third: { animationDelay: "0.28s" },
  // New words come into focus where they stand.
  words: {
    minWidth: 0,
    overflowWrap: "anywhere",
    animationName: { default: appear, [media.reducedMotion]: "none" },
    animationDuration: duration.ui,
    animationTimingFunction: duration.ease,
  },
});

/** The dots, then what Grasp does, where that says more than that it works: `says`, read out either way. */
export const WorkingWords = ({
  words,
  says,
}: {
  words: string;
  says: boolean;
}) => (
  <span {...stylex.props(styles.inner)}>
    <span aria-hidden="true" {...stylex.props(styles.dots)}>
      <span {...stylex.props(styles.dot)} />
      <span {...stylex.props(styles.dot, styles.second)} />
      <span {...stylex.props(styles.dot, styles.third)} />
    </span>
    {says ? (
      <span key={words} {...stylex.props(styles.words)}>
        {words}
      </span>
    ) : (
      <span {...stylex.props(visuallyHidden)}>{words}</span>
    )}
  </span>
);

/** The pill under an answer's words while Grasp goes on: it works, and what it does. */
export const WorkingPill = ({
  words,
  says,
}: {
  words: string;
  says: boolean;
}) => {
  const pill = useGliding<HTMLSpanElement>(says ? words : "", "width");
  return (
    <span data-slot="working-pill" ref={pill} {...stylex.props(styles.pill)}>
      <WorkingWords says={says} words={words} />
    </span>
  );
};
