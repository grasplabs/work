import {
  colors,
  duration,
  font,
  radius,
  shadow,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

// A card on Home, as the day's cards are drawn: its head on the muted
// fill, its body under the head's hairline, its actions in one row at its
// foot; calm at rest and under the pointer (Damsko's Card holds its own
// elevation), and a ring for a moment when its row was picked.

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
  },
  flash: {
    boxShadow: `${shadow.md}, 0 0 0 ${size.ringWidth} ${colors.ring}`,
  },
  // Damsko's Card parts its children by a step; a card on Home gives it
  // one child, so the head and its body meet at the head's hairline alone.
  stack: { display: "flex", flexDirection: "column", minWidth: 0 },
  bar: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    paddingBlock: space["3"],
    paddingInline: space["5"],
    backgroundColor: colors.muted,
    transitionProperty: "background-color",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
  barDone: { backgroundColor: colors.card },
  mark: {
    display: "inline-flex",
    alignItems: "center",
    flexShrink: 0,
    height: font.textLgLine,
    animationName: swapIn,
    animationDuration: motionVars.swap,
    animationTimingFunction: duration.ease,
  },
  // The source's mark as the control that names it: bare, at the mark's
  // own size, its ring round it with focus.
  markButton: {
    display: "inline-flex",
    alignItems: "center",
    margin: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: radius.sm,
    backgroundColor: "transparent",
    color: "inherit",
  },
  // Declined: a neutral mark, in the muted ink, never a tick.
  declined: { display: "inline-flex", color: colors.mutedForeground },
  // Undo, and under it why core refused it, at the head's end.
  undo: {
    display: "flex",
    flexDirection: "column",
    alignItems: "flex-end",
    gap: space["1"],
    flexShrink: 0,
    maxWidth: "16rem",
  },
  undoProblem: {
    margin: 0,
    fontSize: font.textXs,
    lineHeight: font.textXsLine,
    color: colors.destructive,
    textAlign: "end",
  },
  // The mark stands by the title's first line when the title wraps.
  lead: {
    display: "flex",
    alignItems: "flex-start",
    gap: space["3"],
    flexGrow: 1,
    minWidth: 0,
  },
  heading: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    minWidth: 0,
  },
  title: { textWrap: "pretty", overflowWrap: "anywhere" },
  result: { display: "block" },
  // What follows the head (the body) starts with the hairline.
  under: {
    borderBlockStartWidth: size.hairline,
    borderBlockStartStyle: "solid",
    borderBlockStartColor: colors.border,
  },
  body: {
    containerType: "inline-size",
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
  // The card's actions, its next step first, wrapping where it is narrow.
  foot: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
  },
  // The foot's note: muted, at its end, wrapping under the buttons when
  // the card has no room beside them.
  note: {
    flexGrow: 1,
    flexBasis: "14rem",
    minWidth: 0,
    margin: 0,
    paddingInlineStart: space["2"],
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    textAlign: "end",
  },
  // Why core refused: the note's place, in the error's colour, as Undo's.
  problem: { color: colors.destructive },
  // A receipt, the effect key's hash: in the code face, broken anywhere.
  receipt: { fontFamily: font.mono, overflowWrap: "anywhere" },
});
