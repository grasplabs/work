import { colors, duration, media } from "@grasp-os/ui/lib/tokens.stylex";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import { stephensPalette } from "../agents/orb/palette.ts";

// The 128px Orb's silhouette is 88px across. Open from that disc to the
// card's own bounds, leaving the content at its final size throughout.
const open = stylex.keyframes({
  from: { clipPath: "inset(calc(50% - 44px) round 44px)" },
  to: { clipPath: "inset(0 round 0px)" },
});
const reveal = stylex.keyframes({
  from: { opacity: 1, backgroundColor: colors.brandMint },
  "48%": { opacity: 1, backgroundColor: colors.successSubtle },
  to: { opacity: 0, backgroundColor: colors.card },
});
const unfold = stylex.keyframes({
  from: { transform: "scale(1)", opacity: 1 },
  "60%": { transform: "scale(1.6)", opacity: 0 },
  to: { transform: "scale(1.6)", opacity: 0 },
});

const styles = stylex.create({
  frame: { position: "relative" },
  opening: {
    animationName: { default: open, [media.reducedMotion]: "none" },
    animationDuration: duration.open,
    animationTimingFunction: duration.easeInOut,
  },
  veil: {
    position: "absolute",
    inset: 0,
    display: { default: "grid", [media.reducedMotion]: "none" },
    placeItems: "center",
    pointerEvents: "none",
    overflow: "hidden",
    animationName: reveal,
    animationDuration: duration.open,
    animationFillMode: "both",
  },
  orb: {
    display: "grid",
    animationName: unfold,
    animationDuration: duration.open,
    animationTimingFunction: duration.easeInOut,
    animationFillMode: "both",
  },
});

/** Mount around the finished card once, when the interview closes. */
export const StephenDoneMorph = ({ children }: { children: ReactNode }) => {
  const reduced = useReducedMotion();
  const [opened, setOpened] = useState(reduced);
  if (reduced && !opened) {
    setOpened(true);
  }
  return (
    <div
      {...stylex.props(styles.frame, !opened && styles.opening)}
      onAnimationEnd={(event) => {
        if (event.target === event.currentTarget) {
          setOpened(true);
        }
      }}
    >
      {children}
      {!opened && (
        <div aria-hidden="true" {...stylex.props(styles.veil)}>
          <div {...stylex.props(styles.orb)}>
            <AgentOrb palette={stephensPalette} state="complete" size="lg" />
          </div>
        </div>
      )}
    </div>
  );
};
