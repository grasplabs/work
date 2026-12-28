import { errorCodeOf } from "@grasp-os/shared/errors";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

import { CoreTimeoutError } from "../core/core.ts";
import type { Session } from "../core/core.ts";
import { useCoreAction } from "../core/use-core-action.ts";
import { tellDesks } from "./sync.ts";

/**
 * What `work` gives, once every page has read again what it shows. Where
 * core refused it because the teammate is another by now, the next try is
 * on what was read again; any other failure shows while the pages still read.
 * With core out of reach they stay as they are: a read would fail as well,
 * and take what the person wrote along with the page.
 */
const thenRead = async <T>(work: Promise<T>): Promise<T> => {
  let done: T;
  try {
    done = await work;
  } catch (error) {
    if (errorCodeOf(error) === "teammate.conflict") {
      await tellDesks();
    } else if (!(error instanceof CoreTimeoutError)) {
      void tellDesks();
    }
    throw error;
  }
  await tellDesks();
  return done;
};

/**
 * Changes something of a teammate itself, its name, its owner, whether it
 * runs: the page shows it only as core has it, so the change is over once
 * it is read again. One that failed may have gone through in part, so the
 * page is read again then too.
 */
export const useChange = () => {
  const { t } = useLingui();
  const { busy, run } = useCoreAction();
  const [failure, setFailure] = useState<string>();
  const change = async <T>(
    work: (session: Session) => Promise<T>
  ): Promise<T | undefined> => {
    setFailure(undefined);
    return await run(
      async (session) => await thenRead(work(session)),
      (reason, error) => {
        setFailure(
          errorCodeOf(error) === "teammate.conflict"
            ? t`This changed in the meantime. Check it and try again.`
            : reason
        );
      }
    );
  };
  return {
    busy,
    failure,
    change,
    clear: () => {
      setFailure(undefined);
    },
  };
};
