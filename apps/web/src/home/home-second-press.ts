import { nothing } from "@grasp-os/ui/lib/utils";
import { useEffect, useEffectEvent, useState } from "react";
import type { RefObject } from "react";

// A press that takes its card away never lets a second one act on what
// comes in its place. The card keeps its room while the mouse that pressed
// rests there (`useRoom`). And on every screen, a finger's too, which
// rests nowhere, a press straight after another in the same place does
// nothing on a card unless it is on the same button (`useSecondPress`).

/** How long after a press, in milliseconds, and how near it, in pixels, the next is taken for a second one. */
const soon = 800;
const near = 12;

/** The card the mouse pressed in and still rests on. */
export interface Room {
  id: string;
  /** How tall it was as it was pressed. */
  height: number;
}

/** The mail or other card `target` is in; none in the tray round the mails. */
const cardAt = (target: EventTarget | null): HTMLElement | null => {
  const card =
    target instanceof Element
      ? target.closest<HTMLElement>("[data-home-mail], [data-home-slot]")
      : null;
  return card?.dataset.homeSlot === "mail" ? null : card;
};

/** The room of the card in `box` the mouse pressed in, taken while it `waits`, until the mouse leaves it. */
export const useRoom = (
  box: RefObject<HTMLElement | null>,
  waits: (id: string) => boolean
): Room | undefined => {
  const [room, setRoom] = useState<Room>();
  const onPress = useEffectEvent(({ target, pointerType }: PointerEvent) => {
    const card = cardAt(target);
    const id = card?.dataset.homeMail ?? card?.dataset.homeItem ?? "";
    if (card !== null && waits(id)) {
      setRoom(
        pointerType === "touch" ? undefined : { id, height: card.offsetHeight }
      );
    }
  });
  useEffect(() => {
    const cards = box.current;
    if (cards === null) {
      return nothing;
    }
    const heard = new AbortController();
    const { signal } = heard;
    cards.addEventListener(
      "pointerdown",
      (event) => {
        onPress(event);
      },
      { signal }
    );
    cards.addEventListener(
      "pointerout",
      ({ target, relatedTarget }) => {
        if (cardAt(target) !== cardAt(relatedTarget)) {
          setRoom(undefined);
        }
      },
      { signal }
    );
    return () => {
      heard.abort();
    };
  }, [box]);
  return room;
};

/** Stops a second press in the same place from acting on a button in `box` the first one wasn't on. */
export const useSecondPress = (box: RefObject<HTMLElement | null>) => {
  useEffect(() => {
    const cards = box.current;
    if (cards === null) {
      return nothing;
    }
    let last: { at: number; x: number; y: number; on: Element | null } = {
      at: -soon,
      x: 0,
      y: 0,
      on: null,
    };
    let stray = false;
    const heard = new AbortController();
    const how = { capture: true, signal: heard.signal };
    document.addEventListener(
      "pointerdown",
      ({ target, timeStamp: at, clientX: x, clientY: y }) => {
        const on =
          target instanceof Element ? target.closest("a, button") : null;
        stray =
          at - last.at < soon &&
          Math.hypot(x - last.x, y - last.y) < near &&
          on !== last.on;
        last = { at, x, y, on: stray ? last.on : on };
      },
      how
    );
    cards.addEventListener(
      "click",
      (event) => {
        // A click from the keyboard counts no presses.
        if (stray && event.detail > 0) {
          event.preventDefault();
          event.stopPropagation();
        }
      },
      how
    );
    return () => {
      heard.abort();
    };
  }, [box]);
};
