import { useEffect, useRef } from "react";
import type { MouseEvent, RefObject } from "react";

// How a step's way on is pressed (setup-card.tsx): by Enter from anywhere on
// the step, and once however fast it is clicked.

/** What opens over the step and takes the keys while it is there. */
const overIt = "[role=dialog], [role=alertdialog], [role=menu], [role=listbox]";

/** A key typed into a field, or pressed on a control, is that control's own. */
const ownsEnter = (target: EventTarget | null): boolean =>
  target instanceof HTMLElement &&
  (target.isContentEditable ||
    target.closest(
      `input, textarea, select, button, a, [role=textbox], ${overIt}`
    ) !== null);

/**
 * Enter goes on: it presses the step's main button (the first it names),
 * unless a field or a control has the key or already did something with it
 * (a menu is closed by the time it gets here), or a dialog or a menu is open.
 * Held down, it goes on once: its repeats would press the steps after too.
 */
export const useEnterGoesOn = (): RefObject<HTMLDivElement | null> => {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      if (
        event.key !== "Enter" ||
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        ownsEnter(event.target) ||
        document.querySelector(overIt) !== null
      ) {
        return;
      }
      const main = ref.current?.querySelector("button");
      if (main === null || main === undefined || main.disabled) {
        return;
      }
      event.preventDefault();
      main.click();
    };
    document.addEventListener("keydown", press);
    return () => {
      document.removeEventListener("keydown", press);
    };
  }, []);
  return ref;
};

/** The second press of a double click goes no further than here. */
export const oncePerDoubleClick = (event: MouseEvent): void => {
  if (event.detail > 1) {
    event.stopPropagation();
  }
};
