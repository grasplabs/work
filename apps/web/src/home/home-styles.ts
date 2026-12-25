import { colors, font, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// Home's room, the same whether the day is full, clear, or still loading
// (home-page.tsx, home-pending.tsx), so Home never moves its first words;
// Home's own buttons at its corner, beside the chat's.

// The cards stand beside the list only when both have their room, else
// below it: so they do with the chat docked beside Home in a window of
// 1440. The list is at a width its rows fill, less where Home is narrow, so
// the card gets the rest: room for a sender and a recipient on one line.
// Literal, as a container query takes no var().
const beside = "@container (width >= 43rem)";
const roomy = "@container (width >= 56rem)";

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
  // Home's own buttons at the page bar's height, where the frame lays the
  // chat's button (frame/app-frame.tsx), on its layer…
  corner: {
    display: "flex",
    alignItems: "center",
    gap: space["1"],
    position: "absolute",
    insetBlockStart: `calc((${size.appShellBar} - ${size.sidebarIconButton}) / 2)`,
    insetInlineEnd: `calc(${size.appShellPageInline} - (${size.sidebarIconButton} - ${size.sidebarIcon}) / 2)`,
    zIndex: 25,
  },
  // …and a button and a gap before it, while the card has it.
  cornerBesideChat: {
    insetInlineEnd: `calc(${size.appShellPageInline} - (${size.sidebarIconButton} - ${size.sidebarIcon}) / 2 + ${size.sidebarIconButton} + ${space["1"]})`,
  },
  // Home scrolls on its own below the floating corner bar (Home's own, chat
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
  // One column, then two once the page has room for both (`beside`),
  // centred so a wide screen gives its extra room to both sides evenly,
  // never to the middle.
  page: {
    boxSizing: "content-box",
    display: "grid",
    gridTemplateColumns: {
      default: "minmax(0, 1fr)",
      [beside]: "clamp(17.5rem, 36cqi, 25rem) minmax(0, 1fr)",
    },
    alignItems: "start",
    maxWidth: { default: size.containerDefault, [beside]: "71rem" },
    marginInline: "auto",
    paddingInline: { default: 0, [roomy]: space["8"] },
    columnGap: { default: space["6"], [roomy]: space["12"] },
    rowGap: space["8"],
  },
  // The greeting and the list, and the card of work suites under them: they
  // stay in view beside the cards. Focus comes here, unmarked, once a button
  // in that card is gone: it is a place to go on from, not a control.
  left: {
    containerType: "inline-size",
    display: "flex",
    flexDirection: "column",
    gap: space["8"],
    position: { default: "static", [beside]: "sticky" },
    top: space["5"],
    minWidth: 0,
    outline: "none",
  },
  /** Where it stays, as tall as it is now (use-stays-beside.ts). */
  stays: (top: number) => ({ top: `${top}px` }),
  // The card of work suites while the cards stand under the list: after them.
  // It takes focus as `left` does.
  after: {
    containerType: "inline-size",
    minWidth: 0,
    outline: "none",
  },
  intro: { display: "flex", flexDirection: "column", gap: space["4"] },
  name: { color: colors.mutedForeground },
  // Each sentence breaks into even lines, so no short tail hangs under a
  // long first line.
  said: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    minHeight: font.textLgLine,
    textWrap: "balance",
  },
  // The cards' column: what couldn't be read, over the cards (or who is there while none waits).
  cards: {
    position: "relative",
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    minWidth: 0,
  },
  // A card for each row, one under the other. Brought into view, each
  // stands as far under the pane's edge as the first does at rest.
  stream: {
    display: { default: "flex", ":empty": "none" },
    flexDirection: "column",
    gap: space["5"],
    minWidth: 0,
  },
});
