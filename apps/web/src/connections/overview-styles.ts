import { space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

// The Connectors page's column and its head's places, for the read page
// (routes/_shell.connectors.index.tsx) and the waiting one
// (integrations-skeleton.tsx).

const PHONE = "@container page-header (width < 40rem)";

export const overviewStyles = stylex.create({
  // The column: the page's full width, so the connectors stand one or two to a line.
  column: {
    display: "grid",
    gap: space["7"],
    width: "100%",
    minWidth: 0,
  },
  // On a phone (the header under 40rem) the row is the column's width: the field takes what the
  // buttons leave, and under 9rem of it they go to the next line (ui#93).
  actions: {
    display: "flex",
    flexWrap: "wrap",
    alignItems: "center",
    gap: space["2"],
    width: { default: "auto", [PHONE]: "100cqi" },
  },
  search: {
    width: { default: "16rem", [PHONE]: "auto" },
    flexGrow: { default: 0, [PHONE]: 1 },
    flexShrink: { default: 0, [PHONE]: 1 },
    flexBasis: { default: "auto", [PHONE]: 0 },
    minWidth: { default: null, [PHONE]: "9rem" },
  },
  tabs: { marginBlockEnd: space["7"] },
  lists: {
    display: "flex",
    flexDirection: "column",
    gap: space["10"],
    minWidth: 0,
  },
  // The way back from a kind to every app, quiet over the title.
  back: { justifySelf: "start", marginInlineStart: `calc(-1 * ${space["3"]})` },
});
