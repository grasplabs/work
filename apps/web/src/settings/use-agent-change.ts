import { useRouter } from "@tanstack/react-router";
import { useState } from "react";

import { changeThenRefresh } from "../core/change-then-refresh.ts";
import type { Session } from "../core/core.ts";
import { useCoreAction } from "../core/use-core-action.ts";

/**
 * A change asked of core, then the page read again; whether it was made.
 * The open dialog or page shows the failure unless `report` handles it.
 */
export type Change = (
  action: (session: Session) => Promise<unknown>,
  report?: (why: string) => void
) => Promise<boolean>;

export const useAgentChange = () => {
  const router = useRouter();
  const { busy, run } = useCoreAction();
  // Dropped files and a schedule's Undo can overlap. Keep the first failure
  // until the next separate action, even if a sibling save succeeds.
  const [saves, setSaves] = useState<{
    pending: number;
    failure: string | undefined;
  }>({ pending: 0, failure: undefined });
  const clear = () => {
    setSaves((state) => ({ ...state, failure: undefined }));
  };
  const failed = (why: string) => {
    setSaves((state) => ({ ...state, failure: state.failure ?? why }));
  };
  const change: Change = async (action, report) => {
    setSaves((state) => ({
      pending: state.pending + 1,
      failure: state.pending === 0 ? undefined : state.failure,
    }));
    const done = await run(async (session) => {
      await changeThenRefresh(
        async () => {
          await action(session);
        },
        async () => {
          await router.invalidate({ sync: true });
        }
      );
      return true;
    }, report ?? failed);
    setSaves((state) => ({ ...state, pending: state.pending - 1 }));
    return done === true;
  };
  return {
    busy: busy || saves.pending > 0,
    failure: saves.failure,
    run,
    clear,
    change,
  };
};
