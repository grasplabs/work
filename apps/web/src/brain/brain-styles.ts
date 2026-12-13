import { colors, size, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// The Brain's room in the card, for its layout and for the page that waits
// for the brain to be read, so nothing moves when it arrives.

export const brainStyles = stylex.create({
  // The card edge to edge, no frame padding or scrollbar: for the Brain map, and for a memory's
  // document, which draws its own bar in the Artifact workspace.
  canvasBody: {
    display: "flex",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minHeight: 0,
    overflow: "hidden",
    padding: 0,
  },
  // The Brain keeps its own scroll panes inside the same insets as AppShellPage.
  body: {
    display: "flex",
    flexGrow: 1,
    flexShrink: 1,
    flexBasis: 0,
    minHeight: 0,
    paddingBlockStart: space["7"],
    paddingBlockEnd: size.appShellPageRoomBelow,
    paddingInline: size.appShellPageInline,
  },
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
  pane: { flexGrow: 1, minHeight: 0, overflowY: "auto" },
  // The parent breadcrumb, lists and their placeholders share the page's edges.
  wideColumn: {
    display: "flex",
    flexDirection: "column",
    gap: space["8"],
    boxSizing: "border-box",
    width: "100%",
    minWidth: 0,
  },
});
