import { nothing } from "@grasp-os/ui/lib/utils";
import { useEffect, useState } from "react";
import type { RefObject } from "react";

/**
 * Whether the person points at a Soul, or at the whole link, button, choice
 * or row (`data-soul-row`) it stands in, or has moved there by keyboard. One
 * that isn't `pointable` never hears of it.
 */
export const usePointed = (
  box: RefObject<HTMLElement | null>,
  pointable = true
): boolean => {
  const [pointed, setPointed] = useState(false);
  useEffect(() => {
    if (!pointable) {
      return nothing;
    }
    const host =
      box.current?.closest("a, button, label, [data-soul-row]") ?? box.current;
    const heard = new AbortController();
    const { signal } = heard;
    const on = () => {
      setPointed(true);
    };
    const off = () => {
      setPointed(false);
    };
    host?.addEventListener("pointerenter", on, { signal });
    host?.addEventListener("pointerleave", off, { signal });
    host?.addEventListener("pointercancel", off, { signal });
    host?.addEventListener("focusout", off, { signal });
    host?.addEventListener(
      "focusin",
      () => {
        if (host.matches(":focus-visible, :has(:focus-visible)")) {
          on();
        }
      },
      { signal }
    );
    return () => {
      heard.abort();
    };
  }, [box, pointable]);
  return pointable && pointed;
};
