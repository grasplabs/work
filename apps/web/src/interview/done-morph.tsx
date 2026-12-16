import {
  colors,
  duration,
  media,
  radius,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { AgentOrb } from "../agents/orb/agent-orb.tsx";
import { stephensPalette } from "../agents/orb/palette.ts";

// Grow only the mint surface, starting at the 128px Orb's 88px silhouette.
// The finished card fades in at its full size, including its type and shadow.
const open = stylex.keyframes({
  from: { opacity: 0 },
  "30%": { opacity: 0 },
  "76%": { opacity: 1 },
  to: { opacity: 1 },
});
const reveal = stylex.keyframes({
  from: {
    clipPath: "inset(calc(50% - 44px) round 44px)",
    backgroundColor: colors.brandMint,
    opacity: 1,
  },
  "46%": {
    clipPath: `inset(0 round ${radius.xl})`,
    backgroundColor: colors.successSubtle,
    opacity: 1,
  },
  to: {
    clipPath: `inset(0 round ${radius.xl})`,
    backgroundColor: colors.card,
    opacity: 0,
  },
});
const unfold = stylex.keyframes({
  from: { transform: "scale(1)", opacity: 1 },
  "76%": { transform: "scale(1.6)", opacity: 0 },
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
    animationTimingFunction: duration.ease,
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
    <div {...stylex.props(styles.frame)}>
      <div
        {...stylex.props(!opened && styles.opening)}
        onAnimationEnd={(event) => {
          if (event.target === event.currentTarget) {
            setOpened(true);
          }
        }}
      >
        {children}
      </div>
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
