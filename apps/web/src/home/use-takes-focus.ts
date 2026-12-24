import { useLayoutEffect, useRef } from "react";

/**
 * Gives an element focus once `wanted` is set, for a part that takes the
 * place of the one just pressed. A new object in it asks again. `left`:
 * only the focus that went with what it took the place of, so whoever is
 * somewhere else on the page by then stays there.
 */
export const useTakesFocus = <Focused extends HTMLElement>(
  wanted: object | boolean | undefined,
  { left = false }: { left?: boolean } = {}
) => {
  const element = useRef<Focused>(null);
  useLayoutEffect(() => {
    if (
      wanted !== undefined &&
      wanted !== false &&
      (!left || document.activeElement === document.body)
    ) {
      element.current?.focus({ preventScroll: true });
    }
  }, [wanted, left]);
  return element;
};
