import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// Home's room, the same whether the day is full, clear, or still loading
// (home-page.tsx, home-pending.tsx), so Home never moves its first words:
// no bar of its own, the greeting first.

/** The list's column at its widest: two thirds of the cards' reading width. */
const leftWidth = `calc(${size.containerDefault} * 2 / 3)`;

export const homeStyles = stylex.create({
  // What the frame's card leaves under its banners, filled: the bar, then
  // the pane that scrolls under it.
  screen: {
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    flexBasis: 0,
    minWidth: 0,
    minHeight: 0,
    position: "relative",
  },
  // Tune Home's button at the page bar's height, where the frame lays the
  // chat's button (frame/app-frame.tsx), on its layer…
  tune: {
    position: "absolute",
    insetBlockStart: `calc((${size.appShellBar} - ${size.sidebarIconButton}) / 2)`,
    insetInlineEnd: `calc(${size.appShellPageInline} - (${size.sidebarIconButton} - ${size.sidebarIcon}) / 2)`,
    zIndex: 25,
  },
  // …and a button and a gap before it, while the card has it.
  tuneBesideChat: {
    insetInlineEnd: `calc(${size.appShellPageInline} - (${size.sidebarIconButton} - ${size.sidebarIcon}) / 2 + ${size.sidebarIconButton} + ${space["1"]})`,
  },
  // The page scrolls on its own, calm, with no bar of its own: room at its
  // head for the frame's own bar, and at its foot for the chat's box and,
  // over it, a notice such as "Connect an AI provider", so the last card
  // is never under them.
  pane: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    paddingBlockStart: `calc(${size.appShellBar} + ${space["3"]})`,
    paddingBlockEnd: `calc(${space["24"]} + ${space["24"]})`,
    paddingInline: space["6"],
  },
  // The page's own frame: the pane's whole width, which the page queries
  // for its gutters and columns.
  frame: {
    containerType: "inline-size",
    width: "100%",
    paddingBlockStart: space["10"],
  },
  // One column, then two once the page has room for both: the list as wide
  // as its rows need, the cards at their reading width, both at most their
  // own width so a wide screen gives its extra room to both sides evenly,
  // never to the middle.
  page: {
    boxSizing: "content-box",
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      "@container (width >= 52rem)": "minmax(0, 2fr) minmax(0, 3fr)",
    },
    maxWidth: {
      default: size.containerDefault,
      "@container (width >= 52rem)": `calc(${leftWidth} + ${size.containerDefault} + ${space["10"]})`,
    },
    marginInline: "auto",
    paddingInline: {
      default: space["2"],
      "@container (width >= 52rem)": space["6"],
      "@container (width >= 68rem)": space["8"],
    },
    columnGap: space["10"],
    rowGap: space["12"],
    alignItems: "start",
  },
  // The greeting and the list: they stay in view beside the cards.
  left: {
    containerType: "inline-size",
    display: "flex",
    flexDirection: "column",
    gap: space["8"],
    position: { default: "static", "@container (width >= 52rem)": "sticky" },
    top: space["10"],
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
  // The cards' column: what Home's preferences just changed, and what
  // couldn't be read, over the cards.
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
