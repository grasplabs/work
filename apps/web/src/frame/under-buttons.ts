import { space } from "@grasp-os/ui/lib/tokens.stylex";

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
 */
export const goesUnderButtons = (page: HTMLElement | null): (() => void) => {
  const heard = new AbortController();
  const faded = new Set<HTMLElement>();
  page?.addEventListener(
    "scroll",
    ({ target }) => {
      if (
        !(target instanceof HTMLElement) ||
        target.clientWidth < page.clientWidth
      ) {
        return;
      }
      if (target.scrollTop <= 0) {
        bare(target);
        faded.delete(target);
        return;
      }
      faded.add(target);
      const below =
        target.getBoundingClientRect().top - page.getBoundingClientRect().top;
      Object.assign(target.style, {
        maskImage: `linear-gradient(to bottom, ${underButtons.fade})`,
        // Longer by what it starts above the page, so it reaches the foot.
        maskSize: `100% calc(100% + ${space["20"]})`,
        // A scroller that starts below the fade has none of it, and keeps its foot.
        maskPosition: `0 calc(min(${target.scrollTop * 3}px, max(0px, ${space["20"]} - ${below}px)) - ${space["20"]})`,
        maskRepeat: "no-repeat",
      });
    },
    { capture: true, passive: true, signal: heard.signal }
  );
  return () => {
    heard.abort();
    for (const scroller of faded) {
      bare(scroller);
    }
  };
};
