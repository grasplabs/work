import { durations } from "@grasp-os/ui/lib/tokens.values";
import { useEffect, useState } from "react";
import type { RefObject } from "react";

// The card the address names (`?item=`, as the Memories page links to a
// disagreement's card): it comes into view as Home opens, with a ring for
// a moment.

/** The card of `id` in `list`. */
const cardIn = (list: HTMLElement | null, id: string) =>
  [...(list?.querySelectorAll<HTMLElement>("[data-home-item]") ?? [])].find(
    (card) => card.dataset.homeItem === id
  );

/** The card ringed now: the one `addressed` names, for a moment after Home opens. */
export const useAddressedCard = (
  stream: RefObject<HTMLElement | null>,
  addressed: string | undefined
): string | undefined => {
  const [flash, setFlash] = useState(addressed);
  useEffect(() => {
    const card =
      addressed === undefined ? undefined : cardIn(stream.current, addressed);
    card?.scrollIntoView({ block: "start" });
    const timer = setTimeout(() => {
      setFlash(undefined);
    }, durations.hold);
    return () => {
      clearTimeout(timer);
    };
  }, [stream, addressed]);
  return flash;
};
