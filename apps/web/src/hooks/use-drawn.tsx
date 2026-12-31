import * as stylex from "@stylexjs/stylex";
import { useLocation } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import type { ReactNode } from "react";

import { scrollerOf } from "../scroller-of.ts";

const styles = stylex.create({
  mark: { display: "block", height: "1px" },
});

/** What of a long list is drawn, and what draws more of it. */
interface Drawn {
  drawn: number;
  mark: ReactNode;
  drawFor: (at: number) => void;
  startOver: () => void;
}

const useDrawnList = (
  total: number,
  step: number,
  first: number | (() => number)
): {
  drawn: Drawn;
  reset: (next: number, toTop: boolean) => void;
} => {
  const [drawn, setDrawn] = useState(first);
  const [scrollReset, setScrollReset] = useState(0);
  const scroller = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (scrollReset > 0 && scroller.current?.isConnected === true) {
      scroller.current.scrollTop = 0;
    }
  }, [scrollReset]);
  const drawFor = (at: number): void => {
    setDrawn((count) =>
      count < total && at + 11 >= count ? Math.max(count, at) + step : count
    );
  };
  // The end of what is drawn: once it is near the view, well before it
  // shows, more is drawn. It is a new mark after every step, so it is
  // looked at again. Measured against what scrolls the list, which is
  // often not the window.
  const watch = (mark: HTMLSpanElement | null): (() => void) | undefined => {
    if (mark === null) {
      return undefined;
    }
    const root = scrollerOf(mark);
    scroller.current = root;
    const watcher = new IntersectionObserver(
      (entries) => {
        if (entries.some(({ isIntersecting }) => isIntersecting)) {
          watcher.disconnect();
          setDrawn((count) => count + step);
        }
      },
      { root, rootMargin: "800px" }
    );
    watcher.observe(mark);
    return () => {
      watcher.disconnect();
    };
  };
  return {
    drawn: {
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
      drawFor,
      startOver: () => {
        if (scroller.current?.isConnected === true) {
          scroller.current.scrollTop = 0;
        }
        setDrawn(step);
      },
    },
    reset: (next: number, toTop: boolean) => {
      setDrawn(next);
      if (toTop) {
        setScrollReset((count) => count + 1);
      }
    },
  };
};

/**
 * How many of a long list's `total` rows to draw: the first `step`, and
 * more as the reader nears their end, so a list of thousands opens as
 * fast as a short one. `mark` goes right after the rows; `drawFor` adds
 * the next `step` right away when keyboard focus nears the end, or is on a
 * row that moved past it; `startOver` goes back to the top and the first
 * `step`, for another search. `first` is how many it opens with.
 */
export const useDrawn = (
  total: number,
  step: number,
  first: number | (() => number) = step
): Drawn => useDrawnList(total, step, first).drawn;

/** How many rows each visit's lists had drawn when it was left, by visit, list and scope. */
const left = new Map<string, number>();
/** Bounded so a long session does not hold every visit forever. */
const leftMax = 100;

const remember = (place: string, count: number): void => {
  left.delete(place);
  left.set(place, count);
  while (left.size > leftMax) {
    const oldest = left.keys().next().value;
    if (oldest === undefined) {
      break;
    }
    left.delete(oldest);
  }
};

/**
 * `useDrawn` for a page's own list, named `list`: going back to the page
 * draws as many rows as it had, so it is as tall as it was and the place
 * the person left it at is there to go back to (navigation.ts
 * `startPagesAtTheirTop`). Changing `scope` (a search or filter) starts over
 * from the first `step` and scrolls back to the top.
 */
export const useDrawnOnPage = (
  list: string,
  total: number,
  step: number,
  scope = ""
): Drawn => {
  const visit = useLocation({ select: ({ state }) => state.__TSR_key });
  const place = `${visit} ${list}\0${scope}`;
  const { drawn: shown, reset } = useDrawnList(
    total,
    step,
    () => left.get(place) ?? step
  );
  const [atPlace, setAtPlace] = useState(place);
  const [atScope, setAtScope] = useState(scope);
  if (atPlace !== place) {
    setAtPlace(place);
    const scopeChanged = atScope !== scope;
    if (scopeChanged) {
      setAtScope(scope);
    }
    reset(left.get(place) ?? step, scopeChanged);
  }
  const { drawn } = shown;
  useEffect(() => {
    remember(place, drawn);
  }, [place, drawn]);
  return shown;
};
