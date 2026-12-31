import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useEffect, useState } from "react";

/** Words come one after another on this beat, in ms, however they arrive: as a Soul writes in its own chat. */
const beatMs = 40;

const onBeat = (then: () => void): (() => void) => {
  const id = window.setInterval(then, beatMs);
  return () => {
    window.clearInterval(id);
  };
};

/**
 * How many of `words` show. What stood there when it was first drawn is no
 * news and stands, unless the line is just being said (`comes`); every word
 * after that comes on the beat.
 */
export const useBeat = (words: number, comes: boolean): number => {
  const reduced = useReducedMotion();
  const [shown, setShown] = useState(comes ? 0 : words);
  // Cut short as he was talked over, or no motion wanted: in step at once.
  if (shown > words || (reduced && shown < words)) {
    setShown(words);
  }
  const behind = shown < words && !reduced;
  useEffect(
    () =>
      behind
        ? onBeat(() => {
            setShown((at) => at + 1);
          })
        : undefined,
    [behind]
  );
  return Math.min(shown, words);
};
