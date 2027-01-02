import { durations } from "@grasp-os/ui/lib/tokens.values";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useLayoutEffect, useRef } from "react";
import type { RefObject } from "react";

/**
 * The element takes its new width or height over a moment when `shows`
 * changes, rather than at once: from what it is now, also while it still
 * moves to another. None under reduced motion.
 */
export const useGliding = <T extends HTMLElement>(
  shows: string,
  side: "width" | "height"
): RefObject<T | null> => {
  const element = useRef<T>(null);
  const shown = useRef<string | undefined>(undefined);
  const size = useRef<number | undefined>(undefined);
  const move = useRef<Animation | undefined>(undefined);
  const reduced = useReducedMotion();
  useLayoutEffect(() => {
    const node = element.current;
    if (node === null) {
      return;
    }
    const moving = move.current?.playState === "running";
    if (shown.current === shows) {
      // What it holds may have grown on its own since: where the next move starts.
      if (!moving) {
        size.current = node.getBoundingClientRect()[side];
      }
      return;
    }
    shown.current = shows;
    const from = moving ? node.getBoundingClientRect()[side] : size.current;
    move.current?.cancel();
    const to = node.getBoundingClientRect()[side];
    size.current = to;
    if (from === undefined || reduced || Math.abs(from - to) < 1) {
      return;
    }
    move.current = node.animate(
      [
        { [side]: `${from}px`, overflow: "clip" },
        { [side]: `${to}px`, overflow: "clip" },
      ],
      {
        duration: durations.ui,
        easing: "cubic-bezier(0.22, 1, 0.36, 1)",
        // On a slow device it can begin a frame late: what it goes to must not show first.
        fill: "backwards",
      }
    );
  });
  return element;
};
