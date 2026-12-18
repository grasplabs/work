import { nothing } from "@grasp-os/ui/lib/utils";
import { useEffect, useState } from "react";
import type { RefObject } from "react";

/** Whether focus is in `node` now, on a part of it that isn't going. */
export const hasLiveFocus = (node: HTMLElement | null): boolean => {
  const { activeElement } = document;
  return (
    node !== null &&
    activeElement instanceof Element &&
    node.contains(activeElement) &&
    activeElement.closest("[inert]") === null
  );
};

/**
 * Whether someone rests on `box` while it is `active`: the pointer is over
 * it, or focus is in it. Heard on the box itself, so it needs no listeners
 * on parts that are no controls.
 */
export const useRestsIn = (
  box: RefObject<HTMLElement | null>,
  active: boolean
): boolean => {
  const [over, setOver] = useState(false);
  const [inside, setInside] = useState(false);
  useEffect(() => {
    const node = box.current;
    if (node === null || !active) {
      return nothing;
    }
    const heard = new AbortController();
    const { signal } = heard;
    const isIn = (target: EventTarget | null) =>
      target instanceof Element &&
      node.contains(target) &&
      target.closest("[inert]") === null;
    const look = () => {
      setInside(hasLiveFocus(node));
    };
    // What was pressed goes as the box turns active: where focus and the
    // pointer are is read once that is done, then followed.
    const frame = requestAnimationFrame(() => {
      setOver(node.matches(":hover"));
      look();
    });
    node.addEventListener(
      "pointerover",
      ({ pointerType }) => {
        if (pointerType !== "touch") {
          setOver(true);
        }
      },
      { signal }
    );
    node.addEventListener(
      "pointerout",
      ({ relatedTarget }) => {
        if (!isIn(relatedTarget)) {
          setOver(false);
        }
      },
      { signal }
    );
    node.addEventListener(
      "focusin",
      ({ target }) => {
        if (isIn(target)) {
          setInside(true);
        }
      },
      { signal }
    );
    node.addEventListener(
      "focusout",
      ({ relatedTarget }) => {
        setInside(isIn(relatedTarget));
      },
      { signal }
    );
    return () => {
      cancelAnimationFrame(frame);
      heard.abort();
      setOver(false);
      setInside(false);
    };
  }, [box, active]);
  return active && (over || inside);
};
