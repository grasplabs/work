import { nothing, useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useEffect, useEffectEvent } from "react";
import type { RefObject } from "react";

import { atRest, homeMoved } from "./home-press-guard.ts";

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

/**
 * Brings an element into view once, when what opens and folds in `within`
 * has come to rest: `cause` says when, a new object each time. Scrolled
 * sooner, or once for each part that moves, the page would chase a place
 * that is still going. A newer cause, or the card going, calls it off,
 * and nothing scrolls while someone writes in `within`.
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
    const top = element && pane ? distance(element, pane, block) : 0;
    const writing =
      within.current?.querySelector(":is(input, textarea):focus") ?? null;
    if (pane && top !== 0 && writing === null) {
      // A row pressed leads to its card, where the person aims next: only
      // Home going on by itself holds a press, until it stands still.
      if (block === "nearest") {
        homeMoved();
        pane.addEventListener("scrollend", homeMoved, {
          once: true,
          signal: AbortSignal.timeout(1000),
        });
      }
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
    let current = true;
    const settle = async () => {
      await atRest(within.current);
      if (current) {
        show();
      }
    };
    void settle();
    return () => {
      current = false;
    };
  }, [cause, within]);
};
