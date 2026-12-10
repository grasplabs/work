import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// The Brain's room in the card, for its layout and for the page that waits
// for the brain to be read, so nothing moves when it arrives.

export const brainStyles = stylex.create({
  // Full-bleed canvas container for the Brain map: edge-to-edge with no frame padding or scrollbar.
  canvasBody: {
    display: "flex",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minHeight: 0,
    overflow: "hidden",
    padding: 0,
  },
  // The page, filling the card in the calm room a page keeps (#2503's
  // padded App shell, with extra top air where there is no bar): its
  // sides, top breathing room, and a page's usual room below.
  body: {
    display: "flex",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minHeight: 0,
    paddingBlockStart: `calc(${size.appShellBar} + ${space["3"]})`,
    paddingBlockEnd: space["8"],
    paddingInline: size.appShellPageInline,
  },
  // While the chat's bar stands at the card's foot, room for it below
  // (#2503's shell, `roomForChat`); docked or floating, the chat leaves
  // the page its usual room.
  underChatBar: { paddingBlockEnd: space["24"] },
  // A note's page as one column (brain-article/note-article.tsx), centred at a calm reading
  // measure: its crumbs and actions over it stand in the same column, so every edge lines up.
  noteColumn: {
    boxSizing: "border-box",
    width: "100%",
    maxWidth: "46rem",
    marginInline: "auto",
  },
  // The brain, a part or a note, over which a note's dots are carried in.
  // Its words, where a part sets none, and the atlas's dots take the
  // card's own ink, as #2503's App shell gives its card (the shell's
  // text), where the page's would be the body's.
  page: {
    color: colors.sidebarForeground,
    position: "relative",
    display: "flex",
    flexDirection: "column",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minWidth: 0,
  },
});
