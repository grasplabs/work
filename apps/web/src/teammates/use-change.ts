import { useRouter } from "@tanstack/react-router";

import type { Session } from "../core.ts";
import { frameChanged } from "../frame/frame-read.ts";
import { useCoreAction } from "../use-core-action.ts";
import { tellDesks } from "./sync.ts";

/** Has the page, the sidebar and other windows read teammates again. */
export const useRefresh = (): (() => Promise<void>) => {
  const router = useRouter();
  return async () => {
    tellDesks();
    frameChanged();
    await router.invalidate();
  };
};

/**
 * Changes something of a teammate itself, its name, its owner, whether it
 * runs: the page shows it only as core has it, so the change is over once
 * it is read again.
 */
export const useChange = () => {
  const { busy, failure, run } = useCoreAction();
  const refresh = useRefresh();
  const change = async <T>(
    work: (session: Session) => Promise<T>
  ): Promise<T | undefined> =>
    await run(async (session) => {
      const done = await work(session);
      await refresh();
      return done;
    });
  return { busy, failure, change };
};
