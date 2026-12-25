import type { Session } from "../core.ts";
import { useCoreAction } from "../use-core-action.ts";
import { tellDesks } from "./sync.ts";

/**
 * Changes something of a teammate itself, its name, its owner, whether it
 * runs: the page shows it only as core has it, so the change is over once
 * it is read again. One that failed may have gone through in part, so the
 * page is read again then too, while the reason already shows.
 */
export const useChange = () => {
  const { busy, failure, run, clear } = useCoreAction();
  const change = async <T>(
    work: (session: Session) => Promise<T>
  ): Promise<T | undefined> =>
    await run(async (session) => {
      let done: T;
      try {
        done = await work(session);
      } catch (error) {
        void tellDesks();
        throw error;
      }
      await tellDesks();
      return done;
    });
  return { busy, failure, change, clear };
};
