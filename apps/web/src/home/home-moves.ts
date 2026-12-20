import { nothing } from "@grasp-os/ui/lib/utils";
import { useEffect, useRef } from "react";
import type { RefObject } from "react";

// A card that leaves closes at once, and Home may scroll on, so what was
// aimed at can have made way for a button of somebody else's. For a moment
// after such a move, a press with the mouse or a finger on what acts on a
// card (`data-home-acts`) does nothing. Undo, the fields, all that opens
// and the keyboard always work, and outside that moment everything does.

/** How long after a move such a press does nothing, in milliseconds. */
const holdMs = 800;

/** When Home last moved by itself. */
let movedAt = -Infinity;

/** Home moved its cards by itself, now. */
export const homeMoved = (): void => {
  movedAt = performance.now();
};

const forgetMoves = (): void => {
  movedAt = -Infinity;
};

/** Once what opens and folds in `box` has come to rest. */
export const atRest = async (box: HTMLElement | null): Promise<void> => {
  const moving = (box?.getAnimations?.({ subtree: true }) ?? [])
    // One that never ends, as a shimmer, is no part opening.
    .filter((each) => each.effect?.getTiming().iterations !== Infinity)
    .map(async ({ finished }) => await finished);
  await Promise.allSettled(moving);
};

/** Holds what acts on a card in `box` just after one of `standing`, all that has a place there, left. */
export const useHeldAfterMoves = (
  box: RefObject<HTMLElement | null>,
  standing: readonly string[]
) => {
  const was = useRef(standing);
  useEffect(() => {
    const left = was.current.some((each) => !standing.includes(each));
    was.current = standing;
    const settle = async () => {
      homeMoved();
      await atRest(box.current);
      homeMoved();
    };
    if (left) {
      void settle();
    }
  });
  useEffect(() => {
    const cards = box.current;
    if (cards === null) {
      return nothing;
    }
    const press = (event: MouseEvent) => {
      const { detail, target } = event;
      if (
        // A click from the keyboard counts no presses.
        detail > 0 &&
        performance.now() - movedAt < holdMs &&
        target instanceof Element &&
        target.closest("[data-home-acts] button, button[data-home-acts]")
      ) {
        event.preventDefault();
        event.stopPropagation();
      }
    };
    cards.addEventListener("click", press, true);
    // Home just opened moved nothing yet.
    forgetMoves();
    return () => {
      cards.removeEventListener("click", press, true);
    };
  }, [box]);
};
