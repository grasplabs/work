import {
  colors,
  duration,
  font,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

// A card on Home, as the day's cards are drawn: its head on the muted
// fill, its body under the head's hairline, its actions in one row at its
// foot; calm at rest, and a ring for a moment when its row was picked.

/** A mark taking its new form: it grows in from a little smaller. */
const swapIn = stylex.keyframes({
  from: { opacity: 0, transform: "scale(0.6)" },
  to: { opacity: 1, transform: "none" },
});

export const cardStyles = stylex.create({
  card: {
    minWidth: 0,
    overflow: "clip",
    scrollMarginBlock: space["10"],
    transitionProperty: "box-shadow",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  flash: {
    boxShadow: `${shadow.md}, 0 0 0 ${size.ringWidth} ${colors.ring}`,
  },
  // Damsko's Card parts its children by a step; a card on Home gives it
  // one child, so the head and its body meet at the head's hairline alone.
  stack: { display: "flex", flexDirection: "column", minWidth: 0 },
  head: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["3"],
    paddingBlock: space["3"],
    paddingInline: space["5"],
    backgroundColor: colors.muted,
    transitionProperty: "background-color",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  headDone: { backgroundColor: colors.card },
  mark: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    animationName: swapIn,
    animationDuration: motionVars.swap,
    animationTimingFunction: duration.ease,
  },
  heading: {
    display: "flex",
    flexDirection: "column",
    gap: space["1"],
    flexGrow: 1,
    minWidth: 0,
  },
  title: { textWrap: "pretty", overflowWrap: "anywhere" },
  struck: { textDecorationLine: "line-through" },
  meta: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  end: {
    display: "flex",
    alignItems: "center",
    flexShrink: 0,
    gap: space["1"],
  },
  // What follows the head (the body) starts with the hairline.
  under: {
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  body: {
    display: "flex",
    flexDirection: "column",
    gap: space["5"],
    padding: space["5"],
    minWidth: 0,
  },
  // A body's own parts, a step apart.
  parts: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
  },
  // The card's actions, its next step first, wrapping where the card is narrow.
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  // Why an action waits, muted, under the actions.
  note: {
    margin: 0,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
  },
  // A receipt, the effect key's hash: in the code face, broken anywhere.
  receipt: { fontFamily: font.mono, overflowWrap: "anywhere" },
});
