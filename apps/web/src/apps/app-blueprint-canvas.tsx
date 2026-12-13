import {
  colors,
  font,
  radius,
  shadow,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";

const styles = stylex.create({
  canvas: {
    position: "relative",
    isolation: "isolate",
    display: "flex",
    flexDirection: "column",
    alignItems: "center",
    justifyContent: "safe center",
    gap: space[4],
    paddingInline: space[6],
    textAlign: "center",
    flexGrow: 1,
    width: "100%",
    height: "100%",
    minHeight: 0,
    overflowY: "auto",
    backgroundColor: colors.muted,

    "::before": {
      content: '""',
      position: "absolute",
      inset: 0,
      zIndex: -1,
      backgroundImage: `radial-gradient(circle, color-mix(in oklab, ${colors.foreground} 11%, transparent) 0.8px, transparent 1.1px)`,
      backgroundSize: "20px 20px",
      backgroundPosition: "center",
      maskImage:
        "radial-gradient(ellipse 75% 70% at 50% 50%, black 35%, transparent 100%)",
    },
  },
  frame: {
    position: "relative",
    width: "100%",
    maxWidth: "35rem",
    flexShrink: 0,
    aspectRatio: "5 / 3",
  },
  layer: {
    position: "absolute",
    inset: 0,
    display: "block",
    width: "100%",
    height: "auto",
  },
  // The Orb sits between the tools and the rim, which hides its ground shadow.
  orb: {
    position: "absolute",
    insetInlineStart: "38.5%",
    insetBlockStart: "27%",
    width: "29.5%",
    height: "auto",
    aspectRatio: "1",
  },
  cloud: {
    position: "relative",
    width: "max-content",
    maxWidth: "100%",
    overflowWrap: "anywhere",
    paddingInline: space[4],
    paddingBlock: space[2],
    backgroundColor: colors.foreground,
    color: colors.background,
    borderRadius: radius.full,
    boxShadow: shadow.md,
    fontSize: font.textSm,
    fontWeight: font.weightMedium,
    lineHeight: font.textSmLine,
    "::before": {
      content: '""',
      position: "absolute",
      insetBlockStart: 0,
      insetInline: 0,
      marginInline: "auto",
      width: space[3],
      height: space[3],
      backgroundColor: "inherit",
      transform: "translateY(-40%) rotate(45deg)",
      borderRadius: radius.xs,
    },
  },
});

export const AppBlueprintCanvas = ({
  children,
  hint,
}: {
  children: ReactNode;
  hint: string | undefined;
}) => (
  <div {...stylex.props(styles.canvas)}>
    <div {...stylex.props(styles.frame)}>
      <img
        alt=""
        src="/first-run/new-app/tools.webp"
        width={1120}
        height={672}
        {...stylex.props(styles.layer)}
      />
      {hint === undefined ? null : (
        <AgentOrb live palette="evergreen" style={styles.orb} />
      )}
      <img
        alt=""
        src="/first-run/new-app/rim.webp"
        width={1120}
        height={672}
        {...stylex.props(styles.layer)}
      />
    </div>
    {hint === undefined ? null : (
      <span {...stylex.props(styles.cloud)}>{hint}</span>
    )}
    {children}
  </div>
);
