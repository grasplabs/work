import type { HomeBriefView } from "@grasp-os/shared/home-brief";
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
// for the person's yes among what waits. Refused (asked again too soon),
// Home says why, calmly. Home's arrival, the greeting, its lines, the
// rows and the cards rising in on their beats, plays once a visit, and
// again for the list and the cards once a look again settles.

/** How often Home reads the brief while it is written. */
const pollMs = 1500;

/** The arrival plays once a visit: not again when the person comes back to the page. */
let arrived = false;

/** The beats the list and the cards come in on: the visit's arrival, or a look again. */
type Beats = "arrive" | "settle";

type Core = ReturnType<typeof useCore>;

/** The brief's run now; none when core couldn't say. */
const runStatusOf = async (
  core: Core
): Promise<HomeBriefView["runStatus"] | undefined> => {
  try {
    const view = await core.withSession(
      async (session) => await session.home.read()
    );
    return view.runStatus;
  } catch {
    return undefined;
  }
};

/** Asks for the brief anew: its view, else why not. */
const refreshOf = async (
  core: Core
): Promise<{ view: HomeBriefView } | { reason: string }> => {
  try {
    return {
      view: await core.withSession(
        async (session) => await session.home.refresh()
      ),
    };
  } catch (error) {
    return { reason: changeFailureText(error) };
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
  const [note, setNote] = useState<string>();
  const [beats, setBeats] = useState<Beats | undefined>(() =>
    arrived || still ? undefined : "arrive"
  );
  const polling = asked || running;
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
    let written = false;
    const check = () => {
      void (async () => {
        const status = await runStatusOf(core);
        if (gone || written || status === undefined || status === "running") {
          return;
        }
        written = true;
        // `sync` waits for the read: the sidebar's frame read follows it.
        await router.invalidate({ sync: true });
        if (!gone) {
          setAsked(false);
          setBeats(still ? undefined : "settle");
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
    setNote(undefined);
    setAsking(true);
    const answer = await refreshOf(core);
    setAsking(false);
    if ("reason" in answer) {
      setNote(answer.reason);
    } else if (answer.view.runStatus === "running") {
      setAsked(true);
    } else {
      await router.invalidate({ sync: true });
      setBeats(still ? undefined : "settle");
    }
  };
  return {
    looking,
    note,
    lookAgain: () => {
      void lookAgain();
    },
    arriving: beats === "arrive",
    /** `step` while the list and the cards come in; none once they are in. */
    beat: (step: number): number | undefined =>
      beats === undefined ? undefined : step,
  };
};
