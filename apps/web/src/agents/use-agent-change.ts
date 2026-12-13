import { useRouter } from "@tanstack/react-router";

import { changeThenRefresh } from "../change-then-refresh.ts";
import type { Session } from "../core.ts";
import { useCoreAction } from "../use-core-action.ts";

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
  const { busy, failure, run, clear } = useCoreAction();
  const change: Change = async (action, report) => {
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
    }, report);
    return done === true;
  };
  return { busy, failure, run, clear, change };
};
