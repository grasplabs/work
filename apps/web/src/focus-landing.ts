import { useEffectEvent, useLayoutEffect, useRef } from "react";

// Where keyboard focus goes when what had it goes: an answered item in the
// Inbox (inbox/inbox-page.tsx), an answered card in a workflow's runs panel
// (workflows/runs-panel.tsx). It moves in the same commit that took its
// element away, in a layout effect, so it never rests on the page: a moment
// after a dialog closes, the design kit looks once more and, finding focus
// on the page and what it gave focus to gone, puts it on a neighbour, past
// which a later effect could never tell that focus fell.

/** Whether focus fell to the page: its element went, or was turned off. */
export const focusFell = (): boolean => {
  const active = document.activeElement;
  return (
    active === null ||
    active === document.body ||
    !active.isConnected ||
    active.matches(":disabled")
  );
};

/**
 * Lands focus on `target()` in the commit in which `cause` changed to
 * anything but undefined, where focus fell to the page or still sits where
 * this landed it last (what showed there changed under it); anywhere the
 * person put it since, it stays.
 */
export const useFocusLanding = (
  cause: string | number | undefined,
  target: () => HTMLElement | null | undefined
): void => {
  const landed = useRef<Element | null>(null);
  const targetNow = useEffectEvent(target);
  useLayoutEffect(() => {
    if (cause === undefined) {
      return;
    }
    const still =
      landed.current !== null && document.activeElement === landed.current;
    if (!focusFell() && !still) {
      return;
    }
    const next = targetNow();
    if (next === null || next === undefined) {
      return;
    }
    next.focus({ preventScroll: true });
    landed.current = next;
  }, [cause]);
};
