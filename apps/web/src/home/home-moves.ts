import { nothing } from "@grasp-os/ui/lib/utils";
import { useEffect, useRef } from "react";
import type { RefObject } from "react";

// A card that leaves closes at once, and Home may scroll on, so what was
// aimed at can have made way for a button of somebody else's. For a moment
// after such a move, a press with the mouse or a finger on what acts on a
// card that moved (`data-home-acts`) does nothing. Undo, the fields, all
// that opens, the keyboard and the cards that stood still always work, and
// outside that moment everything does.

/** How long after a move such a press does nothing, in milliseconds. */
const holdMs = 800;

/** When Home last moved by itself. */
let movedAt = -Infinity;
/** The cards that stood still then. */
let still: readonly string[] = [];

/** Home moved its cards by itself, now: all of them, as far as is known. */
export const homeMoved = (): void => {
  movedAt = performance.now();
  still = [];
};

const forgetMoves = (): void => {
  movedAt = -Infinity;
};

const isJustMoved = () => performance.now() - movedAt < holdMs;

/** Once what opens and folds in `box` has come to rest. */
export const atRest = async (box: HTMLElement | null): Promise<void> => {
  const moving = (box?.getAnimations?.({ subtree: true }) ?? [])
    // One that never ends, as a shimmer, is no part opening.
    .filter((each) => each.effect?.getTiming().iterations !== Infinity)
    .map(async ({ finished }) => await finished);
  await Promise.allSettled(moving);
};

/** A card on Home, or a mail in the card of them all. */
export interface Standing {
  id: string;
  /** It left, and its line stands there. */
  left: boolean;
  open: boolean;
}

/** Holds what acts on a card in `box` just after one of `standing`, all of them as they are drawn, left. */
export const useHeldAfterMoves = (
  box: RefObject<HTMLElement | null>,
  standing: readonly Standing[]
) => {
  const was = useRef(standing);
  /** Where the box stood on the screen at the last press in it. */
  const pressedAt = useRef<number>(undefined);
  useEffect(() => {
    const before = was.current;
    was.current = standing;
    const now = new Map(standing.map((each) => [each.id, each]));
    const leaves = before.some(({ id, left }) => {
      const next = now.get(id);
      return next === undefined || (next.left && !left);
    });
    if (!leaves) {
      return;
    }
    // The first that left, or opened as another did: what is over it stands still.
    const first = before.findIndex(({ id, left, open }) => {
      const next = now.get(id);
      return next === undefined || next.left !== left || next.open !== open;
    });
    const another = isJustMoved();
    homeMoved();
    const at = movedAt;
    const settle = async () => {
      await atRest(box.current);
      // A page that got shorter can have moved all of it.
      const top = box.current?.getBoundingClientRect().top;
      if (!another && movedAt === at && top === pressedAt.current) {
        still = before.slice(0, first).map(({ id }) => id);
      }
    };
    void settle();
  });
  useEffect(() => {
    const cards = box.current;
    if (cards === null) {
      return nothing;
    }
    const press = (event: MouseEvent) => {
      const { detail, target } = event;
      pressedAt.current = cards.getBoundingClientRect().top;
      const acts =
        target instanceof Element
          ? target.closest("[data-home-acts] button, button[data-home-acts]")
          : null;
      const card = acts?.closest<HTMLElement>(
        "[data-home-mail], [data-home-slot]"
      )?.dataset;
      // A click from the keyboard counts no presses.
      if (
        detail > 0 &&
        card !== undefined &&
        isJustMoved() &&
        !still.includes(card.homeMail ?? card.homeSlot ?? "")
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
