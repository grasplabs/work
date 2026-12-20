import { duration, space } from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { arrival } from "./collapsible-section.tsx";
import type { DepartStage } from "./home-departed.ts";

// Where each of Home's cards stands: it rises into place as it comes, and
// the line it leaves once settled fades out.

const fadeOut = stylex.keyframes({ from: { opacity: 1 }, to: { opacity: 0 } });

const styles = stylex.create({
  slot: { minWidth: 0, scrollMarginBlockStart: space["5"] },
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
  slot = itemId,
  stage,
  children,
}: {
  itemId: string;
  /** What Home knows its place by (home-looked-at.ts), where that isn't its item. */
  slot?: string;
  stage: DepartStage | undefined;
  children: ReactNode;
}) => {
  const leaving = stage === "leaving";
  return (
    <div
      aria-hidden={leaving ? true : undefined}
      data-home-item={itemId}
      data-home-slot={slot}
      data-home-card-stage={stage ?? "open"}
      inert={leaving}
      {...stylex.props(styles.slot, leaving ? styles.leaving : arrival.rise)}
    >
      {children}
    </div>
  );
};
