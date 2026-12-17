import { duration, media } from "@grasp-os/ui/lib/tokens.stylex";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useState } from "react";

// A page's placeholders keep their room from the first frame but show only
// once the wait is long enough to notice: a page that comes sooner never
// flashes them. What is known before the read (the page's title, its tabs,
// its way back) isn't a placeholder and shows at once. The router's own wait
// (navigation.ts) keeps the last page up before any of this stands.

/** How long a skeleton holds its room unseen, in ms. */
export const skeletonGraceMs = 150;

/** How many skeletons are on show now. */
let onShow = 0;

/**
 * Whether the skeleton shows yet: after `ms`, or at once where it takes over
 * from one on show (a layout's skeleton giving way to its page's), so one
 * wait never blinks.
 */
export const useDelayedShow = (ms: number = skeletonGraceMs): boolean => {
  const [shown, setShown] = useState(() => onShow > 0);
  useEffect(() => {
    if (shown) {
      onShow += 1;
      return () => {
        onShow -= 1;
      };
    }
    const timer = setTimeout(() => {
      setShown(true);
    }, ms);
    return () => {
      clearTimeout(timer);
    };
  }, [ms, shown]);
  return shown;
};

const styles = stylex.create({
  // Opacity alone: the room is the same before, during and after.
  waiting: {
    opacity: 0,
    transitionProperty: "opacity",
    transitionDuration: {
      default: duration.mark,
      [media.reducedMotion]: "0s",
    },
    transitionTimingFunction: duration.ease,
  },
  shown: { opacity: 1 },
});

/**
 * The style that holds a page's placeholders unseen for the grace, then
 * fades them in: for the box that holds them, last of its styles.
 */
export const useSkeletonReveal = () => {
  const shown = useDelayedShow();
  return [styles.waiting, shown && styles.shown];
};
