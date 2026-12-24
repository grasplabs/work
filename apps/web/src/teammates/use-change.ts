import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

import type { Session } from "../core.ts";
import { codeOf } from "../error-words.ts";
import { useCoreAction } from "../use-core-action.ts";
import { tellDesks } from "./sync.ts";

/** What `work` gives, once every page has read again what it shows. */
const thenRead = async <T>(work: Promise<T>): Promise<T> => {
  try {
    return await work;
  } finally {
    await tellDesks();
  }
};

/**
 * Changes something of a teammate itself, its name, its owner, whether it
 * runs: the page shows it only as core has it, so the change is over once
 * it is read again, one refused or cut off too: the teammate may be another
 * by then.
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
          codeOf(error) === "teammate.conflict"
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
