import { duration, space } from "@grasp-os/ui/lib/tokens.stylex";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import type { ReactNode } from "react";

import { arrival } from "./collapsible-section.tsx";
import type { DepartStage } from "./home-departed.ts";

// Where each of Home's cards stands: it rises into place as it comes, and
// the line it leaves once settled fades out. That line is shorter than the
// card was, so it keeps the card's room while the mouse that pressed rests
// there (home-second-press.ts).

const fadeOut = stylex.keyframes({ from: { opacity: 1 }, to: { opacity: 0 } });

const styles = stylex.create({
  slot: { minWidth: 0, scrollMarginBlockStart: space["5"] },
  leaving: {
    animationName: fadeOut,
    animationDuration: motionVars.leave,
    animationTimingFunction: duration.ease,
    animationFillMode: "both",
  },
  kept: (height: number) => ({ minHeight: `${height}px` }),
  // The mouse went on: the cards under it close up.
  given: {
    minHeight: 0,
    transitionProperty: "min-height",
    transitionDuration: motionVars.ui,
    transitionTimingFunction: duration.ease,
  },
});

/** How tall the line of a card that left is: as the card was while it has its `room`. */
export const roomStyle = (room: number | undefined) =>
  room === undefined ? styles.given : styles.kept(room);

/** The place of the card of `itemId`, and where it is in its leave. */
export const CardSlot = ({
  itemId,
  slot = itemId,
  stage,
  room,
  children,
}: {
  itemId: string;
  /** What Home knows its place by (home-looked-at.ts), where that isn't its item. */
  slot?: string;
  stage: DepartStage | undefined;
  /** How tall the card was, while its line keeps that room. */
  room?: number | undefined;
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
      {...stylex.props(
        styles.slot,
        leaving ? styles.leaving : arrival.rise,
        stage !== undefined && roomStyle(room)
      )}
    >
      {children}
    </div>
  );
};
