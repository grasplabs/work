import { space } from "@grasp-os/ui/lib/tokens.stylex";
import { nothing } from "@grasp-os/ui/lib/utils";

import { underButtons } from "./under-buttons.stylex.ts";

const bare = (scroller: HTMLElement): void => {
  for (const property of ["image", "size", "position", "repeat"]) {
    scroller.style.removeProperty(`mask-${property}`);
  }
};

/**
 * Has what scrolls in `page` fade away under the frame's floating buttons:
 * the page itself, or a scroller as wide within it. The fade comes down
 * with the scroll, so at rest there is nothing to see, and faster than the
 * page goes up, so it is there before a page's title reaches the buttons.
 * While what scrolls still holds a dark stage (`data-night`), the frame's
 * buttons are white on it and must not sit over a faded light card.
 */
export const goesUnderButtons = (page: HTMLElement | null): (() => void) => {
  if (page === null) {
    return nothing;
  }
  const heard = new AbortController();
  const scrolled = new Set<HTMLElement>();
  const paint = (scroller: HTMLElement): void => {
    if (scroller.scrollTop <= 0) {
      bare(scroller);
      scrolled.delete(scroller);
      return;
    }
    scrolled.add(scroller);
    if (
      scroller.matches("[data-night]") ||
      scroller.querySelector("[data-night]") !== null
    ) {
      bare(scroller);
      return;
    }
    const below =
      scroller.getBoundingClientRect().top - page.getBoundingClientRect().top;
    Object.assign(scroller.style, {
      maskImage: `linear-gradient(to bottom, ${underButtons.fade})`,
      // Longer by what it starts above the page, so it reaches the foot.
      maskSize: `100% calc(100% + ${space["20"]})`,
      // A scroller that starts below the fade has none of it, and keeps its foot.
      maskPosition: `0 calc(min(${scroller.scrollTop * 3}px, max(0px, ${space["20"]} - ${below}px)) - ${space["20"]})`,
      maskRepeat: "no-repeat",
    });
  };
  page.addEventListener(
    "scroll",
    ({ target }) => {
      if (
        !(target instanceof HTMLElement) ||
        target.clientWidth < page.clientWidth
      ) {
        return;
      }
      paint(target);
    },
    { capture: true, passive: true, signal: heard.signal }
  );
  // IntersectionObserver toggles `data-night` after scrolling; catch it with no further scroll.
  const watched = new MutationObserver(() => {
    for (const scroller of scrolled) {
      if (scroller.isConnected) {
        paint(scroller);
      } else {
        scrolled.delete(scroller);
      }
    }
  });
  watched.observe(page, {
    subtree: true,
    attributes: true,
    attributeFilter: ["data-night"],
  });
  return () => {
    heard.abort();
    watched.disconnect();
    for (const scroller of scrolled) {
      bare(scroller);
    }
  };
};
