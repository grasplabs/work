import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// Home's room, the same whether the day is full, clear, or still loading
// (home-page.tsx, home-pending.tsx), so Home never moves its first words;
// Tune Home's button at its corner, beside the chat's.

// The list's column: room for the longest title the catalogs give a row,
// with realistic names, on one line in every language: French's "Vos
// déclencheurs ne reçoivent plus de nouvelles modifications de Microsoft
// 365" at 550px in the row's type (Geist, text-base), and the row's own
// 66px around it (its tile 32 and gap 12, a gap 12 and the chevron's 10;
// the row's insets reach past the column, listOutset), so 616px: 38.5rem.
const listWidth = "38.5rem";

// The cards stand beside the list only when both have their room, else
// below it: the list's 38.5rem, the gap's 2.5rem (space-10), a card's 24rem
// (its foot on one line in every language: Spanish's Rechazar and
// Concederlo, and three round buttons, 382px), and the page's gutters,
// 2 × 2rem (space-8): 69rem. Literal, as a container query takes no var().
const beside = "@container (width >= 69rem)";

export const homeStyles = stylex.create({
  // Fill the card below its banners.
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
  // Home scrolls on its own below the floating corner bar (Tune Home, chat
  // and mobile menu buttons), with the shell's usual room below the last card,
  // so scrolled rows and cards never pass behind the corner controls.
  pane: {
    flexGrow: 1,
    minHeight: 0,
    overflowY: "auto",
    marginBlockStart: size.appShellBar,
    paddingBlockStart: 0,
    paddingBlockEnd: size.appShellPageRoomBelow,
    paddingInline: space["6"],
  },
  // The page's own frame: the pane's whole width, which the page queries
  // for its gutters and columns. Combined with `pane`'s `appShellBar`
  // offset (48px + 20px = 68px), the greeting starts at the same line.
  frame: {
    containerType: "inline-size",
    width: "100%",
    paddingBlockStart: space["5"],
  },
  // One column, then two once the page has room for both (`beside`): the
  // list at its own width, the cards at their reading width at most, both
  // centred so a wide screen gives its extra room to both sides evenly,
  // never to the middle.
  page: {
    boxSizing: "content-box",
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [beside]: `${listWidth} minmax(0, 1fr)`,
    },
    maxWidth: {
      default: size.containerDefault,
      [beside]: `calc(${listWidth} + ${space["10"]} + ${size.containerDefault})`,
    },
    marginInline: "auto",
    paddingInline: {
      default: space["2"],
      "@container (width >= 42rem)": space["6"],
      [beside]: space["8"],
    },
    columnGap: space["10"],
    rowGap: space["12"],
    alignItems: "start",
  },
  // The greeting and the list, and the card of more apps under them: they
  // stay in view beside the cards. In one column they are the page's own
  // rows, so that card can stand after the cards that wait (`more`).
  left: {
    display: { default: "contents", [beside]: "flex" },
    flexDirection: "column",
    gap: space["8"],
    position: { default: "static", [beside]: "sticky" },
    top: space["5"],
    minWidth: 0,
  },
  // Focus comes here once the card under it is dismissed, unmarked: it is
  // a place to go on from, not a control.
  leading: {
    containerType: "inline-size",
    display: "flex",
    flexDirection: "column",
    gap: space["8"],
    minWidth: 0,
    outline: "none",
  },
  // An offer never stands between a person and what waits on them.
  more: { order: { default: 1, [beside]: 0 } },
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
  // The cards' column: what couldn't be read, over the cards (or the shutter).
  cards: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    minWidth: 0,
  },
  // Each card carries its own bottom gap inside its collapsible grid slot so
  // leaving cards close up smoothly; the negative end margin keeps the bottom flush.
  stream: {
    display: "flex",
    flexDirection: "column",
    gap: 0,
    margin: 0,
    marginBlockEnd: `calc(-1 * ${space["6"]})`,
    padding: 0,
    listStyleType: "none",
  },
});
