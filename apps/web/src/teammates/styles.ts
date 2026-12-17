import {
  colors,
  space,
  size,
  media,
  font,
  radius,
  duration,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

const phone = media.maxSm;
const orb = { default: "96px", [phone]: "min(52px, 13vw)" };
const cross = stylex.keyframes({
  from: { transform: "translateY(100%)", opacity: 0 },
  to: { transform: "translateY(0)", opacity: 1 },
});
export const styles = stylex.create({
  page: {
    width: "100%",
    maxWidth: size.containerDefault,
    marginInline: "auto",
    display: "flex",
    flexDirection: "column",
    gap: space["4"],
    minWidth: 0,
    paddingBlockEnd: space["10"],
    overflowWrap: "anywhere",
  },
  row: {
    display: "flex",
    gap: space["2"],
    alignItems: "center",
    flexWrap: "wrap",
    minWidth: 0,
  },
  center: { justifyContent: "center", textAlign: "center" },
  stack: {
    display: "flex",
    flexDirection: "column",
    gap: space["3"],
    minWidth: 0,
  },
  pad: { padding: space["4"], gap: space["3"] },
  lineup: {
    display: "flex",
    justifyContent: "center",
    gap: { default: space["3"], [phone]: space["1"] },
    marginBlockEnd: `calc(-1 * ${space["4"]})`,
    marginBlockStart: space["3"],
  },
  link: {
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    color: { default: colors.mutedForeground, ":hover": colors.foreground },
    textDecoration: "none",
    fontSize: { default: font.textSm, [phone]: font.textXs },
    minWidth: 0,
    borderRadius: radius.lg,
  },
  picked: { color: colors.foreground, fontWeight: font.weightMedium },
  name: {
    maxWidth: orb,
    whiteSpace: "nowrap",
    overflow: "hidden",
    textOverflow: "ellipsis",
  },
  separate: { marginInlineEnd: { default: space["7"], [phone]: space["2"] } },
  orb: { width: orb, height: orb },
  mini: { width: space["8"], height: space["8"] },
  line: {
    display: "flex",
    alignItems: "center",
    position: "relative",
    zIndex: 1,
  },
  rule: {
    height: size.hairline,
    backgroundColor: colors.borderStrongColor,
    flexGrow: 1,
  },
  crossed: {
    animationName: {
      default: cross,
      "@media (prefers-reduced-motion: reduce)": "none",
    },
    animationDuration: duration.ui,
  },
  end: { marginInlineStart: "auto" },
  summary: { cursor: "pointer", fontSize: font.textSm },
  rail: {
    display: "grid",
    gridTemplateColumns: "repeat(4,minmax(0,1fr))",
    alignItems: "center",
    textAlign: "center",
    fontSize: font.textXs,
    gap: space["1"],
  },
  muted: { color: colors.mutedForeground },
  fullAddress: {
    display: { default: "inline", [phone]: "block" },
    whiteSpace: "nowrap",
    fontSize: font.textXs,
    overflowX: "auto",
    maxWidth: "100%",
  },
  suffix: { maxWidth: "calc(100% - 5rem)", minWidth: 0 },
  address: {
    fontSize: { default: font.textBase, [phone]: font.textXs },
    color: colors.mutedForeground,
    whiteSpace: "nowrap",
    overflowX: "auto",
    maxWidth: "100%",
  },
});
