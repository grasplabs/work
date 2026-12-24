import {
  colors,
  font,
  media,
  size,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { iconVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";

// What the parts of the teammates' pages share. The grounds and edges of
// what is decided in are Home's own (home/home-mail-styles.ts).

export const look = stylex.create({
  list: {
    display: "flex",
    flexDirection: "column",
    margin: 0,
    padding: 0,
    listStyleType: "none",
  },
  grow: { flexGrow: 1, flexBasis: 0, minWidth: 0 },
  row: {
    display: "flex",
    alignItems: "center",
    gap: space["2"],
    minWidth: 0,
  },
  stack: {
    display: "flex",
    flexDirection: "column",
    minWidth: 0,
  },
  /** An icon before words, as small and as quiet as they are. */
  quietIcon: {
    [iconVars.size]: size.iconSm,
    display: "inline-flex",
    flexShrink: 0,
    color: colors.mutedForeground,
  },
  /** One line of words, cut where its room ends. */
  line: {
    display: "block",
    minWidth: 0,
    overflow: "hidden",
    whiteSpace: "nowrap",
    textOverflow: "ellipsis",
  },
  /** Something whole that can be pressed, with no look of its own. */
  press: {
    boxSizing: "border-box",
    minWidth: 0,
    margin: 0,
    padding: 0,
    borderWidth: 0,
    fontFamily: font.sans,
    textAlign: "start",
    color: colors.foreground,
    backgroundColor: "transparent",
    cursor: "pointer",
  },
  /** It gives a little under a press. */
  gives: {
    transform: {
      default: null,
      ":active": { default: "scale(0.98)", [media.reducedMotion]: null },
    },
  },
  small: { fontSize: font.textSm, lineHeight: font.textSmLine },
  tiny: { fontSize: font.textXs, lineHeight: font.textXsLine },
  muted: { color: colors.mutedForeground },
  medium: { fontWeight: font.weightMedium },
});
