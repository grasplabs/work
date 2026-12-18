import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// What a card that is no mail adds to the tray's own grounds and edges
// (home-mail-styles.ts): its head, whose title is read whole, and the room
// between the parts of its body.

export const cardStyles = stylex.create({
  head: {
    display: "flex",
    alignItems: "center",
    gap: space["3"],
    boxSizing: "border-box",
    minWidth: 0,
    minHeight: "4rem",
    paddingBlock: space["3"],
  },
  /** When it came in, level with the title's first line. */
  came: { alignSelf: "flex-start" },
  // What is asked is never cut: it wraps beside the source's logo.
  title: { display: "block", textWrap: "pretty", overflowWrap: "anywhere" },
  // Its parts ask how wide the card is.
  body: {
    containerType: "inline-size",
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
  },
  // A body's own parts, a step apart.
  parts: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
  },
  /** Parts that open under a line, set apart from it. */
  opened: { paddingBlockStart: space["4"], paddingBlockEnd: space["1"] },
});
