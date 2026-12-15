import { colors, font, media, space } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";

export const styles = stylex.create({
  root: {
    position: "relative",
    "::before": {
      content: '""',
      pointerEvents: "none",
      position: "absolute",
      inset: 0,
      backgroundImage: `radial-gradient(circle, color-mix(in srgb, ${colors.foreground} 18%, transparent) 1.1px, transparent 1.4px)`,
      backgroundSize: "20px 20px",
      backgroundPosition: "center",
    },
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "center",
    width: "100%",
    height: "100%",
    minWidth: 0,
    minHeight: 0,
  },
  canvas: {
    position: "relative",
    display: "block",
    width: "100%",
    maxWidth: "45rem",
    aspectRatio: "3 / 2",
    minHeight: 0,
    pointerEvents: "none",
    // Resolve the scene's inks here, where light-dark() and the person's accent apply.
    color: { default: colors.foreground, [media.forcedColors]: "CanvasText" },
    fill: { default: colors.card, [media.forcedColors]: "Canvas" },
    stroke: { default: colors.ring, [media.forcedColors]: "Highlight" },
  },
  step: {
    position: "relative",
    flexShrink: 0,
    margin: 0,
    paddingBlock: space[2],
    paddingInline: space[4],
    fontFamily: font.sans,
    fontSize: font.textSm,
    lineHeight: font.textSmLine,
    color: colors.mutedForeground,
    textAlign: "center",
    overflowWrap: "anywhere",
  },
});
