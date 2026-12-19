import { homePreferencesErrors } from "@grasp-os/shared/home-preferences";
import { toast } from "@grasp-os/ui/components/toast";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { changeFailureText } from "../core-dropped-error.ts";
import { writingMs } from "../teammates/sync.ts";
import { useCore } from "../use-core.ts";

// "Look again": asks core to make the person's Home brief anew
// (`home.makeBrief`) and reloads Home once done. If another tab or run is
// already making it (`making`), polls `home.brief` until it settles, then
// reloads Home. Refused, a toast says why at the page's corner so Home's
// own lines never shift.

/** How often Home checks whether an in-flight brief finished. */
const pollMs = 1500;

type Core = ReturnType<typeof useCore>;

/** Whether a brief is still being made; undefined when core couldn't say. */
const isMaking = async (core: Core): Promise<boolean | undefined> => {
  try {
    const view = await core.withSession(
      async (session) => await session.home.brief()
    );
    return view.making;
  } catch {
    return undefined;
  }
};

/** Asks core to make the brief anew; returns true once through, false if refused. */
const makeBrief = async (core: Core): Promise<boolean> => {
  try {
    await core.withSession(async (session) => await session.home.makeBrief());
    return true;
  } catch (error) {
    const tell =
      homePreferencesErrors.codeOf(error) === "home.brief_running"
        ? toast.info
        : toast.error;
    tell(changeFailureText(error));
    return false;
  }
};

/**
 * Look again: refreshes the person's brief via `home.makeBrief` and polls
 * `home.brief` whenever a run is already in progress (`making`).
 */
export const useLookAgain = (making: boolean) => {
  const core = useCore();
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  useEffect(() => {
    let gone = false;
    let settled = false;
    const check = () => {
      void (async () => {
        const still = await isMaking(core);
        if (gone || settled || still === undefined || still) {
          return;
        }
        settled = true;
        await router.invalidate({ sync: true });
      })();
    };
    const timer = making && !asking ? setInterval(check, pollMs) : undefined;
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [making, asking, core, router]);
  const looking = asking || making;
  const lookAgain = async () => {
    if (looking) {
      return;
    }
    setAsking(true);
    const done = await makeBrief(core);
    if (done) {
      await router.invalidate({ sync: true });
    }
    setAsking(false);
  };
  return {
    looking,
    lookAgain: () => {
      void lookAgain();
    },
  };
};

/** Reads Home again while a teammate is writing a draft on it, so its row says when that is done. */
export const useWhileWriting = (writing: boolean): void => {
  const router = useRouter();
  useEffect(() => {
    const timer = writing
      ? setInterval(() => {
          void router.invalidate();
        }, writingMs)
      : undefined;
    return () => {
      clearInterval(timer);
    };
  }, [writing, router]);
};
