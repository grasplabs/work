/**
 * Runs `onLeft` once focus has left `box` altogether, never as it goes from
 * one part of it to another. Left by a press, it waits for that very pointer
 * to be let go: what goes under a press would move what is pressed from
 * under it. A press that is cancelled (a scroll) leaves all as it was.
 * Gives what stops it.
 */
export const watchLeaving = (
  box: HTMLElement,
  onLeft: () => void
): (() => void) => {
  const listening = new AbortController();
  const { signal } = listening;
  /** The pointer that is down, where it went down, and whether focus left while it was. */
  let press: { id: number; inside: boolean; left: boolean } | undefined;
  const isInside = (target: EventTarget | null): boolean =>
    target instanceof Node && box.contains(target);
  const left = () => {
    // Another window may have the focus now, or it came back meanwhile.
    if (!isInside(document.activeElement)) {
      onLeft();
    }
  };
  const end = ({ pointerId, type }: PointerEvent) => {
    if (press?.id !== pointerId) {
      return;
    }
    const leaves = press.left && type === "pointerup";
    press = undefined;
    if (leaves) {
      left();
    }
  };
  document.addEventListener(
    "pointerdown",
    ({ pointerId, target }) => {
      press ??= { id: pointerId, inside: isInside(target), left: false };
    },
    { capture: true, signal }
  );
  document.addEventListener("pointerup", end, { capture: true, signal });
  document.addEventListener("pointercancel", end, { capture: true, signal });
  // On the document, so a field has kept what was typed in it by then.
  document.addEventListener(
    "focusout",
    ({ target, relatedTarget }) => {
      // A press on a button of its own counts as staying, also where the
      // browser gives a pressed button no focus (Safari).
      if (
        !isInside(target) ||
        isInside(relatedTarget) ||
        press?.inside === true
      ) {
        return;
      }
      if (press === undefined) {
        // What a press opens takes focus once it is drawn, as the button
        // pressed goes: until then nothing has it.
        queueMicrotask(left);
      } else {
        press.left = true;
      }
    },
    { signal }
  );
  return () => {
    listening.abort();
  };
};
