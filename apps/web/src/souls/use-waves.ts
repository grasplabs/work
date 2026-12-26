import { nothing } from "@grasp-os/ui/lib/utils";
import { useEffect, useEffectEvent } from "react";

// When a Soul waves to who points at it: to somebody who stays there, not to
// a pointer on its way past, and not again for a good while, whichever of
// them waved. Every other time it only looks up.

/** So long somebody stays with one before it waves, in ms. */
const STAYS = 700;
/** So long none of them waves again, in ms. */
const RESTS = 90_000;

/** When the last of them waved. */
let waved = Number.NEGATIVE_INFINITY;

/** Has one wave, by `wave`, which says whether it does, to who has been `pointed` at it a while. */
export const useWaves = (pointed: boolean, wave: () => boolean): void => {
  const greet = useEffectEvent(() => {
    const now = performance.now();
    if (now - waved > RESTS && wave()) {
      waved = now;
    }
  });
  useEffect(() => {
    if (!pointed) {
      return nothing;
    }
    const timer = setTimeout(greet, STAYS);
    return () => {
      clearTimeout(timer);
    };
  }, [pointed]);
};
