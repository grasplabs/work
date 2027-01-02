import { useEffect, useRef } from "react";
import type { MouseEvent, RefObject } from "react";

// How a step's way on is pressed (setup-card.tsx): by Enter from anywhere on
// the step, and once however fast it is clicked.

/** A key typed into a field, or pressed on a control, is that control's own. */
const ownsEnter = (target: EventTarget | null): boolean =>
  target instanceof Element &&
  ((target instanceof HTMLElement && target.isContentEditable) ||
    target.closest(
      "input, textarea, select, button, a, [role=textbox], [role=button], [role=link], [role=menu], [role=menuitem], [role=menuitemcheckbox], [role=menuitemradio], [role=option], [role=listbox], [role=combobox]"
    ) !== null);

/**
 * Enter goes on: it presses the step's main button (the first it names),
 * unless a field or a control has the key, another handler took it, or a
 * dialog or menu is open over the step. Held down, it goes on once: its
 * repeats would press the steps after too.
 */
export const useEnterGoesOn = (): RefObject<HTMLDivElement | null> => {
  const ref = useRef<HTMLDivElement | null>(null);
  useEffect(() => {
    const press = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.key !== "Enter" ||
        event.repeat ||
        event.isComposing ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        ownsEnter(event.target) ||
        document.querySelector(
          "[role=dialog], [role=alertdialog], [role=menu]:not([hidden])"
        ) !== null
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
