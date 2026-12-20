import { nothing } from "@grasp-os/ui/lib/utils";
import { useLayoutEffect, useState } from "react";
import type { RefObject } from "react";

import { paneOf } from "./use-settled-scroll.ts";

/** How far Home's left column keeps from the pane's edges as it stays, in pixels (home-styles.ts `left`). */
const gap = 20;

/**
 * Whether `column` stays in view beside the cards, or the cards stand
 * `under` it (neither until it is measured), and where it then stays:
 * from the pane's top, or, taller than the pane, as far over it as its end
 * needs to be in view, so a long list is read to its last row.
 */
export const useStaysBeside = (column: RefObject<HTMLElement | null>) => {
  const [stays, setStays] = useState({ beside: false, under: false, top: gap });
  useLayoutEffect(() => {
    const box = column.current;
    const pane = box === null ? undefined : paneOf(box);
    if (box === null || pane === undefined) {
      return nothing;
    }
    const measure = () => {
      const beside = getComputedStyle(box).position === "sticky";
      const top = Math.min(gap, pane.clientHeight - box.offsetHeight - gap);
      setStays((was) =>
        was.beside === beside && was.under !== beside && was.top === top
          ? was
          : { beside, under: !beside, top }
      );
    };
    // Before the page is first drawn, so nothing is seen to change places.
    measure();
    const resized = new ResizeObserver(measure);
    resized.observe(box);
    resized.observe(pane);
    return () => {
      resized.disconnect();
    };
  }, [column]);
  return stays;
};
