import { useState } from "react";

import type { Repeat } from "./core-connection.ts";
import { changeFailureText, CoreDroppedError } from "./core-dropped-error.ts";
import type { Session } from "./core.ts";
import { useCore } from "./use-core.ts";

/**
 * Runs a change against core on the signed-in person's session: `busy`
 * while it runs, and `failure` saying why it didn't go through. `report`
 * sends that reason somewhere else instead. A change whose connection
 * dropped under it says it may have gone through (`changeFailureText`),
 * and `dropped` says so too, for a row whose own words would say it
 * didn't save; unless it is safe twice (`repeat`), when it is made once
 * more on the next connection.
 */
export const useCoreAction = () => {
  const core = useCore();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const [dropped, setDropped] = useState(false);
  const run = async <T>(
    action: (session: Session) => Promise<T>,
    report: (reason: string) => void = setFailure,
    repeat: Repeat = {}
  ): Promise<T | undefined> => {
    setBusy(true);
    setFailure(undefined);
    setDropped(false);
    let result: T | undefined;
    try {
      result = await core.withSession(action, undefined, repeat);
    } catch (error) {
      setDropped(error instanceof CoreDroppedError);
      report(changeFailureText(error));
    }
    setBusy(false);
    return result;
  };
  return { busy, failure, dropped, run };
};
