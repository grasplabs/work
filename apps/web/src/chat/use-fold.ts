import { useState } from "react";
import type { UIEvent } from "react";
import { flushSync } from "react-dom";

/**
 * Words of which only the beginning shows, until somebody asks for all of
 * them or reaches into what is folded away: a link there by the keyboard,
 * words found on the page, a selection. The browser scrolls their box to
 * those, past its beginning, and nothing on the page would bring that back.
 */
export const useFold = () => {
  const [all, setAll] = useState(false);
  return {
    all,
    setAll,
    onScroll: ({ currentTarget: box }: UIEvent<HTMLElement>) => {
      if (box.scrollTop === 0) {
        return;
      }
      flushSync(() => {
        setAll(true);
      });
      const reached = document.activeElement;
      // It stands further down now that all of it shows.
      if (reached !== null && box.contains(reached)) {
        reached.scrollIntoView({ block: "nearest" });
      }
    },
  };
};
