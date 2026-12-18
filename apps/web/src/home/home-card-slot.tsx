import { duration } from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { arrival } from "./collapsible-section.tsx";
import type { DepartStage } from "./home-departed.ts";

// Where Home's one card, or its bundle of drafts, stands: it rises into
// place as it is shown, and what it left fades out before the next comes.

const fadeOut = stylex.keyframes({ from: { opacity: 1 }, to: { opacity: 0 } });

const styles = stylex.create({
  slot: { minWidth: 0 },
  leaving: {
    animationName: fadeOut,
    animationDuration: motionVars.leave,
    animationTimingFunction: duration.ease,
    animationFillMode: "both",
  },
});

/** The place of the card of `itemId`, and where it is in its leave. */
export const CardSlot = ({
  itemId,
  stage,
  children,
}: {
  itemId: string;
  stage: DepartStage | undefined;
  children: ReactNode;
}) => {
  const leaving = stage === "leaving";
  return (
    <div
      aria-hidden={leaving ? true : undefined}
      data-home-item={itemId}
      data-home-card-stage={stage ?? "open"}
      inert={leaving}
      {...stylex.props(styles.slot, leaving ? styles.leaving : arrival.rise)}
    >
      {children}
    </div>
  );
};
