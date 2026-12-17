import { radius, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// The agents' cards' own boxes (agent-card.tsx), shared with the cards that
// wait for them (skeletons.tsx) so the grid stays put as it loads: a module
// of its own, as the waiting page comes with the app and the cards don't.

export const agentCardStyles = stylex.create({
  grid: {
    display: "grid",
    gridTemplateColumns: "repeat(auto-fill, minmax(min(100%, 17.5rem), 1fr))",
    // The tallest card sets the row height, with the same floor while loading.
    gridAutoRows: "minmax(7rem, auto)",
    gap: space["3"],
    margin: 0,
    padding: 0,
    listStyle: "none",
  },
  item: { display: "grid", alignSelf: "stretch", minWidth: 0 },
  desk: {
    position: "relative",
    boxSizing: "border-box",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr) auto",
    alignItems: "center",
    columnGap: space["3"],
    height: "100%",
    paddingBlock: space["5"],
    paddingInlineStart: space["5"],
    paddingInlineEnd: space["4"],
    borderRadius: radius.xl,
    cornerShape: radius.shape,
  },
  words: {
    alignSelf: "start",
    position: "relative",
    display: "grid",
    gridTemplateColumns: "minmax(0, 1fr)",
    gap: space["1"],
    minWidth: 0,
  },
  orb: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    width: "4.5rem",
    height: "4.5rem",
  },
});
