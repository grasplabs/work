import * as stylex from "@stylexjs/stylex";
import { createContext, use, useLayoutEffect, useRef } from "react";

import type { StephenState, StephenStep } from "./stephen-actor.tsx";

// A place for Stephen on a step: an empty box as large as he is to be
// there. While it is on the page and `here`, he is at it; the step says
// nothing of how he gets there (stephen-actor.tsx).

/** A place on the page, as the stage hears of it. */
export interface Spot {
  rating: number | undefined;
  label?: string | undefined;
  id: string;
  step: StephenStep;
  state: StephenState;
  fallback: boolean;
  element: HTMLElement;
}

/** A place that comes on the page, or leaves it. */
export interface Mark {
  spot: Spot;
  on: boolean;
}

/** The stage above, if there is one (stephen-stage.tsx). */
export const StageContext = createContext<((mark: Mark) => void) | null>(null);

export const RoomOpening = createContext(false);

const styles = stylex.create({
  // Nothing of its own to see or to press.
  spot: { display: "block", flexShrink: 0, pointerEvents: "none" },
});

export const StephenSpot = ({
  id,
  step,
  state = "idle",
  rating,
  label,
  here = true,
  fallback = false,
  style,
}: {
  /** Names the place: another id is another place he goes to. */
  id: string;
  step: StephenStep;
  state?: StephenState;
  rating?: number | undefined;
  label?: string | undefined;
  /** Whether this is the place he is at, where a step has more than one. */
  here?: boolean;
  /** Only while no other place is on the page. */
  fallback?: boolean;
  /** Its size, and where it is. */
  style?: stylex.StyleXStyles;
}) => {
  const box = useRef<HTMLSpanElement>(null);
  const mark = use(StageContext);
  useLayoutEffect((): (() => void) | undefined => {
    const element = box.current;
    if (mark === null || element === null || !here) {
      return undefined;
    }
    const spot: Spot = { id, step, state, rating, fallback, element, label };
    // A place in a part of the page that isn't shown (the transcript took the stage's room on a
    // narrow window) is none: he goes to the next one, and comes back with it.
    let shown = false;
    const look = (): void => {
      if (shown !== element.offsetWidth > 0) {
        shown = !shown;
        mark({ spot, on: shown });
      }
    };
    look();
    const watch = new ResizeObserver(look);
    watch.observe(element);
    return () => {
      watch.disconnect();
      if (shown) {
        mark({ spot, on: false });
      }
    };
  }, [mark, here, id, step, state, rating, fallback, label]);
  return (
    <span aria-hidden="true" ref={box} {...stylex.props(styles.spot, style)} />
  );
};
