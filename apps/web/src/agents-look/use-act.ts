import { useRef, useState } from "react";

import { failureText } from "../error-words.ts";
import { RefusalError } from "./teammates.ts";

// How a part of the page asks something of a teammate: one thing at a time,
// so a second press joins the first; and why it was refused, said where it
// was asked.

/** Asks once; rejects as `work` does, so a control that waits on it knows. */
export type Act = (work: () => Promise<void>) => Promise<void>;

export const useAct = (): {
  act: Act;
  busy: boolean;
  failed: string | undefined;
} => {
  const running = useRef<Promise<void>>(undefined);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState<string>();
  const run = async (work: () => Promise<void>) => {
    setBusy(true);
    setFailed(undefined);
    try {
      await work();
    } catch (error) {
      setFailed(
        error instanceof RefusalError ? error.message : failureText(error)
      );
      running.current = undefined;
      setBusy(false);
      throw error;
    }
    running.current = undefined;
    setBusy(false);
  };
  return {
    act: async (work) => {
      const asked = running.current ?? run(work);
      running.current = asked;
      await asked;
    },
    busy,
    failed,
  };
};

/** For a press nothing waits on: why it failed is on the page already (`failed`). */
export const unwaited = (asked: Promise<void>): void => {
  void Promise.allSettled([asked]);
};
