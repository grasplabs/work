import * as stylex from "@stylexjs/stylex";
import { useState } from "react";
import type { ReactNode } from "react";

import { scrollerOf } from "./scroller-of.ts";

const styles = stylex.create({
  mark: { display: "block", height: "1px" },
});

/**
 * How many of a long list's `total` rows to draw: the first `step`, and
 * more as the reader nears their end, so a list of thousands opens as
 * fast as a short one. `mark` goes right after the rows; `startOver` goes
 * back to the first `step`, for another search.
 */
export const useDrawn = (
  total: number,
  step: number
): { drawn: number; mark: ReactNode; startOver: () => void } => {
  const [drawn, setDrawn] = useState(step);
  // The end of what is drawn: once it is near the view, well before it
  // shows, more is drawn. It is a new mark after every step, so it is
  // looked at again. Measured against what scrolls the list, which is
  // often not the window.
  const watch = (mark: HTMLSpanElement | null): (() => void) | undefined => {
    if (mark === null) {
      return undefined;
    }
    const watcher = new IntersectionObserver(
      (entries) => {
        if (entries.some(({ isIntersecting }) => isIntersecting)) {
          setDrawn((count) => count + step);
        }
      },
      { root: scrollerOf(mark), rootMargin: "800px" }
    );
    watcher.observe(mark);
    return () => {
      watcher.disconnect();
    };
  };
  return {
    drawn,
    mark:
      total > drawn ? (
        <span
          aria-hidden="true"
          key={drawn}
          ref={watch}
          {...stylex.props(styles.mark)}
        />
      ) : null,
    startOver: () => {
      setDrawn(step);
    },
  };
};
