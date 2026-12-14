import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// Home's room, the same whether the day is full, clear, or still loading
// (home-page.tsx, home-pending.tsx), so Home never moves its first words.

/** The cards' column at its widest: two thirds of the day's reading width. */
const cardsWidth = `calc(${size.containerDefault} * 2 / 3)`;

export const homeStyles = stylex.create({
  // Fill the card below its banners.
  screen: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 0,
    minHeight: 0,
  },
  // Home scrolls on its own, with the shell's usual room below the last card.
  pane: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    paddingBlockStart: space["7"],
    paddingBlockEnd: size.appShellPageRoomBelow,
    paddingInline: space["6"],
  },
  // The page's own frame: the pane's whole width, which the page queries
  // for its gutters and columns.
  frame: {
    containerType: "inline-size",
    width: "100%",
    paddingBlockStart: space["10"],
  },
  // One column, then two once the page has room for both: the day, Home's
  // main content, the larger share (3 : 2), at least 30rem, beside the
  // cards at least 20rem (with the gap and gutters, 56rem); both at most
  // their own width so a wide screen gives its extra room to both sides
  // evenly, never to the middle.
  page: {
    boxSizing: "content-box",
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      "@container (width >= 56rem)": "minmax(0, 3fr) minmax(0, 2fr)",
    },
    maxWidth: {
      default: size.containerDefault,
      "@container (width >= 56rem)": `calc(${size.containerDefault} + ${cardsWidth} + ${space["10"]})`,
    },
    marginInline: "auto",
    paddingInline: {
      default: space["2"],
      "@container (width >= 56rem)": space["6"],
      "@container (width >= 68rem)": space["8"],
    },
    columnGap: space["10"],
    rowGap: space["12"],
    alignItems: "start",
  },
  // The greeting and the day. It scrolls with the page: a day taller than
  // the window, held in view, would keep its last lines out of reach.
  left: {
    containerType: "inline-size",
    display: "flex",
    flexDirection: "column",
    gap: space["8"],
    minWidth: 0,
  },
  intro: { display: "flex", flexDirection: "column", gap: space["4"] },
  name: { color: colors.mutedForeground },
  // Each sentence breaks into even lines, so no short tail hangs under a
  // long first line.
  said: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    textWrap: "balance",
  },
  // The cards' column: what couldn't be read over the cards.
  cards: {
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    minWidth: 0,
  },
  stream: {
    display: "flex",
    flexDirection: "column",
    gap: space["6"],
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
});
