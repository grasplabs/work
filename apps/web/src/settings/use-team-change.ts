import { roleErrors } from "@grasp-os/shared/roles";
import { useLingui } from "@lingui/react/macro";
import { useState } from "react";

import { changeThenRefresh } from "../change-then-refresh.ts";
import { changeFailureText, CoreDroppedError } from "../core-dropped-error.ts";
import { codeOf } from "../error-words.ts";

/**
 * Runs a change to a team, then reads the teams again with `refresh`,
 * whatever came of it: `busy` while it runs, and `failure` saying why it
 * didn't go through, which `run` also hands back (nothing once it did).
 */
export const useTeamChange = (refresh: () => Promise<void>) => {
  const { t } = useLingui();
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<string>();
  /**
   * What a refusal core explains says, with its reference (a team gone,
   * the staff list's, a directory pin), or a dropped connection, if it is
   * one.
   */
  const refusalOf = (error: unknown): string | undefined => {
    if (roleErrors.codeOf(error) === "role.forbidden") {
      return t`Only admins can change teams.`;
    }
    return error instanceof CoreDroppedError || codeOf(error) !== undefined
      ? changeFailureText(error)
      : undefined;
  };
  const run = async (
    change: () => Promise<void>,
    failed: string
  ): Promise<string | undefined> => {
    setBusy(true);
    setFailure(undefined);
    let refused: string | undefined;
    try {
      await changeThenRefresh(change, refresh);
    } catch (error) {
      refused = refusalOf(error) ?? failed;
    }
    setFailure(refused);
    setBusy(false);
    return refused;
  };
  return { busy, failure, run };
};
