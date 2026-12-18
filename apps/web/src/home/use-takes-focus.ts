import { useLayoutEffect, useRef } from "react";

/**
 * Gives an element focus once `wanted` is set, for a part that takes the
 * place of the one just pressed. A new object in it asks again.
 */
export const useTakesFocus = <Focused extends HTMLElement>(
  wanted: object | boolean | undefined
) => {
  const element = useRef<Focused>(null);
  useLayoutEffect(() => {
    if (wanted !== undefined && wanted !== false) {
      element.current?.focus({ preventScroll: true });
    }
  }, [wanted]);
  return element;
};
