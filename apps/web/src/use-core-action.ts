import { failureText } from "@grasp-os/shared/errors";
import { useState } from "react";

import type { Repeat } from "./core-connection.ts";
import type { Session } from "./core.ts";
import { useCore } from "./use-core.ts";

/**
 * Runs a change against core on the signed-in person's session: `busy`
 * while it runs, and `failure` saying why it didn't go through. `report`
 * sends that reason somewhere else instead. A change whose connection
 * dropped under it says it may have gone through, unless it is safe twice
 * (`repeat`), when it is made once more on the next connection.
 */
export const useCoreAction = () => {
  const core = useCore();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  const run = async <T>(
    action: (session: Session) => Promise<T>,
    report: (reason: string) => void = setFailure,
    repeat: Repeat = {}
  ): Promise<T | undefined> => {
    setBusy(true);
    setFailure(undefined);
    let result: T | undefined;
    try {
      result = await core.withSession(action, undefined, repeat);
    } catch (error) {
      report(failureText(error));
    }
    setBusy(false);
    return result;
  };
  return { busy, failure, run };
};
