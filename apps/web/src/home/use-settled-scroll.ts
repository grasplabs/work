import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useEffect, useEffectEvent } from "react";
import type { RefObject } from "react";

/** The box that scrolls an element: Home's own pane, never the frame round it. */
export const paneOf = (element: HTMLElement): HTMLElement | undefined => {
  for (let box = element.parentElement; box !== null; box = box.parentElement) {
    if (/auto|scroll/u.test(getComputedStyle(box).overflowY)) {
      return box;
    }
  }
  return undefined;
};

const inPixels = (length: string): number =>
  Number(length.replace("px", "")) || 0;

/**
 * How far to scroll for an element to be in view with its scroll margins
 * round it: to its top, or no further than it must. In its pane alone, as
 * `scrollIntoView` would shift the frame round the page too.
 */
const distance = (
  element: HTMLElement,
  pane: HTMLElement,
  block: "nearest" | "start"
): number => {
  const seen = pane.getBoundingClientRect();
  const own = element.getBoundingClientRect();
  const margins = getComputedStyle(element);
  const above = own.top - inPixels(margins.scrollMarginBlockStart) - seen.top;
  const below =
    own.bottom + inPixels(margins.scrollMarginBlockEnd) - seen.bottom;
  if (block === "start" || above < 0) {
    return above;
  }
  return below > 0 ? Math.min(below, above) : 0;
};

/** Once what opens and folds in `box` has come to rest. */
export const atRest = async (box: HTMLElement | null): Promise<void> => {
  const moving = (box?.getAnimations?.({ subtree: true }) ?? [])
    // One that never ends, as a shimmer, is no part opening.
    .filter((each) => each.effect?.getTiming().iterations !== Infinity)
    .map(async ({ finished }) => await finished);
  await Promise.allSettled(moving);
};

/**
 * Brings an element into view once, when what opens and folds in `within`
 * has come to rest: `cause` says when, a new object each time. Scrolled
 * sooner, or once for each part that moves, the page would chase a place
 * that is still going. A newer cause, the card going, or the
 * person scrolling by themselves calls it off.
 */
export const useSettledScroll = (
  cause: object | undefined,
  within: RefObject<HTMLElement | null>,
  target: () => HTMLElement | null | undefined,
  block: "nearest" | "start" = "nearest"
) => {
  const still = useReducedMotion();
  const show = useEffectEvent(() => {
    const element = target();
    const pane = element ? paneOf(element) : undefined;
    if (element && pane) {
      const top = distance(element, pane, block);
      pane.scrollBy({
        top,
        // More than a view away, it is there at once, never in a long glide.
        behavior:
          still || Math.abs(top) > pane.clientHeight ? "auto" : "smooth",
      });
    }
  });
  useEffect(() => {
    if (cause === undefined) {
      return nothing;
    }
    const off = new AbortController();
    const { signal } = off;
    const settle = async () => {
      await atRest(within.current);
      if (!signal.aborted) {
        show();
      }
    };
    void settle();
    const callOff = () => {
      off.abort();
    };
    window.addEventListener("wheel", callOff, { passive: true, signal });
    return callOff;
  }, [cause, within]);
};
