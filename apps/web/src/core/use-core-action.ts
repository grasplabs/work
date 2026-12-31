import { useState } from "react";

import type { Repeat } from "./core-connection.ts";
import { changeFailureText } from "./core-dropped-error.ts";
import type { Session } from "./core.ts";
import { useCore } from "./use-core.ts";

/**
 * Runs a change against core on the signed-in person's session: `busy`
 * while it runs, and `failure` saying why it didn't go through. `report`
 * sends that reason, and the error itself, somewhere else instead. A
 * change whose connection dropped under it says it may have gone through
 * (`changeFailureText`),
 * unless it is safe twice (`repeat`), when it is made once more on the
 * next connection. `clear` forgets the reason, for a question asked
 * again.
 */
export const useCoreAction = () => {
  const core = useCore();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const run = async <T>(
    action: (session: Session) => Promise<T>,
    report: (reason: string, error: unknown) => void = setFailure,
    repeat: Repeat = {}
  ): Promise<T | undefined> => {
    setBusy(true);
    setFailure(undefined);
    let result: T | undefined;
    try {
      result = await core.withSession(action, undefined, repeat);
    } catch (error) {
      report(changeFailureText(error), error);
    }
    setBusy(false);
    return result;
  };
  /** Forgets why the last run didn't go through: a new attempt is about to be offered. */
  const clear = (): void => {
    setFailure(undefined);
  };
  return { busy, failure, run, clear };
};
