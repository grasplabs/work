import { homeBriefErrors } from "@grasp-os/shared/home-brief";
import type { HomeBriefView } from "@grasp-os/shared/home-brief";
import { toast } from "@grasp-os/ui/components/toast";
import { durations } from "@grasp-os/ui/lib/tokens.values";
import { useReducedMotion } from "@grasp-os/ui/lib/utils";
import { useRouter } from "@tanstack/react-router";
import { useEffect, useState } from "react";

import { changeFailureText } from "../core-dropped-error.ts";
import { useCore } from "../use-core.ts";

// "Look again", and how Home comes in. Look again asks for the person's
// brief anew (`home.refresh`): core answers at once, `running` while its
// assistant reads for them, so Home reads the brief every so often
// (`home.read`, which asks no model) until it is written, then reads Home
// whole again: the notices it wrote, and anything it would change, held
// for the person's yes among what waits. Refused, a toast says why, at the
// page's corner, so Home's own lines never shift: calmly when it was asked
// again too soon, as a failure otherwise. Home's arrival, the greeting, its lines, the
// rows and the cards rising in on their beats, plays once a visit, and
// again for the list and the cards once a look again settles.

/** How often Home reads the brief while it is written. */
const pollMs = 1500;

/** The arrival plays once a visit: not again when the person comes back to the page. */
let arrived = false;

/** The beats the list and the cards come in on: the visit's arrival, or a look again. */
type Beats = "arrive" | "settle";

type Core = ReturnType<typeof useCore>;

/** Asks for the brief anew: its view, else none, once a toast said why not. */
const refreshOf = async (core: Core): Promise<HomeBriefView | undefined> => {
  try {
    return await core.withSession(
      async (session) => await session.home.refresh()
    );
  } catch (error) {
    // Asked again too soon is no failure: it says so calmly.
    const tell =
      homeBriefErrors.codeOf(error) === "home.refresh_cooldown"
        ? toast.info
        : toast.error;
    tell(changeFailureText(error));
    return undefined;
  }
};

/**
 * Look again, while the brief is `running` (as Home read it) or was just
 * asked for, and the arrival's beats.
 */
export const useLookAgain = (running: boolean) => {
  const core = useCore();
  const router = useRouter();
  const still = useReducedMotion();
  const [asked, setAsked] = useState(false);
  const [asking, setAsking] = useState(false);
  const [beats, setBeats] = useState<Beats | undefined>(() =>
    arrived || still ? undefined : "arrive"
  );
  const [interrupted, setInterrupted] = useState(false);
  const polling = !interrupted && (asked || running);
  useEffect(() => {
    arrived = true;
  }, []);
  useEffect(() => {
    // Once everything has come in, its arrival is let go of.
    const timer =
      beats === undefined
        ? undefined
        : setTimeout(() => {
            setBeats(undefined);
          }, durations.work + durations.open);
    return () => {
      clearTimeout(timer);
    };
  }, [beats]);
  useEffect(() => {
    // Gone once this effect is let go of; written once the brief is.
    let gone = false;
    let reading = false;
    const check = () => {
      if (reading) {
        return;
      }
      reading = true;
      void (async () => {
        try {
          const view = await core.withSession(
            async (session) => await session.home.read()
          );
          if (gone || view.runStatus === "running") {
            reading = false;
            return;
          }
          await router.invalidate({ sync: true });
          if (!gone) {
            setAsked(false);
            setBeats(still ? undefined : "settle");
          }
        } catch (error) {
          if (!gone) {
            setAsked(false);
            setInterrupted(true);
            toast.error(changeFailureText(error));
          }
        }
      })();
    };
    const timer = polling ? setInterval(check, pollMs) : undefined;
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [polling, core, router, still]);
  const looking = asking || polling;
  const lookAgain = async () => {
    if (looking) {
      return;
    }
    setAsking(true);
    const view = await refreshOf(core);
    setAsking(false);
    if (view === undefined) {
      return;
    }
    if (view.runStatus === "running") {
      setInterrupted(false);
      setAsked(true);
    } else {
      await router.invalidate({ sync: true });
      setBeats(still ? undefined : "settle");
    }
  };
  return {
    looking,
    lookAgain: () => {
      void lookAgain();
    },
    arriving: beats === "arrive",
    /** `step` while the list and the cards come in; none once they are in. */
    beat: (step: number): number | undefined =>
      beats === undefined ? undefined : step,
  };
};
