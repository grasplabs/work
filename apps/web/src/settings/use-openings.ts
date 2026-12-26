import { useState } from "react";

/**
 * A dialog's openings, counted: `opening` is the key of what the dialog
 * holds, so each starts afresh, even one while the last is still closing.
 * `close` closes only the opening it was made in: called late, by an answer
 * that came after its dialog was closed, it never closes a later one.
 */
export const useOpenings = () => {
  const [last, setLast] = useState({ open: false, opening: 0 });
  return {
    ...last,
    show: (): void => {
      setLast((now) => ({ open: true, opening: now.opening + 1 }));
    },
    close: (): void => {
      setLast((now) =>
        now.opening === last.opening ? { ...now, open: false } : now
      );
    },
  };
};
