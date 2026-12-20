import { duration, space } from "@grasp-os/ui/lib/tokens.stylex";
import { nothing } from "@grasp-os/ui/lib/utils";
import { motionVars } from "@grasp-os/ui/lib/vars.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState } from "react";
import type { ReactNode, RefObject } from "react";

import { arrival } from "./collapsible-section.tsx";
import type { DepartStage } from "./home-departed.ts";

// Where each of Home's cards stands: it rises into place as it comes, and
// the line it leaves once settled fades out. That line is shorter than the
// card was: while the mouse that pressed rests there, the card keeps its
// room, so the next one never slides under a second press.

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

/** How tall the card in `slot` was as the mouse pressed in it, until the mouse leaves it. */
const useRoom = (slot: RefObject<HTMLElement | null>): number | undefined => {
  const [room, setRoom] = useState<number>();
  useEffect(() => {
    const box = slot.current;
    if (box === null) {
      return nothing;
    }
    const heard = new AbortController();
    const { signal } = heard;
    box.addEventListener(
      "pointerdown",
      ({ pointerType }) => {
        setRoom(pointerType === "touch" ? undefined : box.offsetHeight);
      },
      { signal }
    );
    box.addEventListener(
      "pointerleave",
      () => {
        setRoom(undefined);
      },
      { signal }
    );
    return () => {
      heard.abort();
    };
  }, [slot]);
  return room;
};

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
  const box = useRef<HTMLDivElement>(null);
  const room = useRoom(box);
  const leaving = stage === "leaving";
  return (
    <div
      aria-hidden={leaving ? true : undefined}
      data-home-item={itemId}
      data-home-slot={slot}
      data-home-card-stage={stage ?? "open"}
      inert={leaving}
      ref={box}
      {...stylex.props(
        styles.slot,
        leaving ? styles.leaving : arrival.rise,
        stage !== undefined &&
          (room === undefined ? styles.given : styles.kept(room))
      )}
    >
      {children}
    </div>
  );
};
