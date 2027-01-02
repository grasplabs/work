import { useEffect, useEffectEvent, useRef } from "react";
import type { ReactNode } from "react";

import { prepare, speak } from "../voice/voice.ts";
import {
  answeredLately,
  useRememberLines,
  useStepTalk,
} from "./step-voice.tsx";

// What Stephen says as a page of the setup arrives, once in a visit: the
// setup's own steps (setup-card.tsx) and the page a member waits on
// (calm-frame.tsx) alike.

/** A sentence ends before the next is said: a title without its own stop gets one. */
const endsSentence = /[.!?…]$/u;

/** What Stephen says on a step: its title, and its line when the line is words alone. */
export const spokenStep = (title: string, body: ReactNode): string => {
  if (typeof body !== "string") {
    return title;
  }
  return `${endsSentence.test(title.trim()) ? title : `${title.trim()}.`} ${body}`;
};

/**
 * What Stephen has said as its step arrived, in this visit: back on a step, he doesn't say it
 * again (Ruben: "he's not going to narrate that again"). Starting the onboarding over loads the
 * page anew, and so forgets it.
 */
const saidOnArrival = new Set<string>();

/**
 * Stephen says `line` as its step arrives, after `delay` ms: once in a visit, not again on the way
 * back, whatever its words are by then (step-voice.tsx keeps which steps he told), and never once
 * `when` no longer holds, though the wait had begun (the step's own work started meanwhile, which
 * he answers instead). A line that changes while the admin is on the step, such as what he found
 * once they connect, is said then. The wait runs from the step's arrival: the step drawn again
 * doesn't start it over. It is fetched from the moment the step opens (if the step before hasn't
 * already), so he starts on time, and remembered as what the step says, to be fetched ahead the
 * next time through. Come on from the step before, he first answers the choice made there, when
 * that is fetched already; when he has just answered something on this step (something gone
 * wrong), the line waits for him to finish it.
 */
export const useSayOnce = (
  line: string,
  delay: number,
  when: boolean
): void => {
  const remember = useRememberLines();
  const talk = useStepTalk();
  // Back on a step he told: the line it opens with isn't said again.
  const heldBack = useRef(talk?.toldBefore === true ? line : null);
  // With the step as it is when the wait is over, so drawing it again meanwhile changes nothing.
  const sayNow = useEffectEvent(() => {
    saidOnArrival.add(line);
    talk?.tell();
    if (talk !== null && answeredLately(talk.step)) {
      speak(line, { after: true });
    } else {
      const first = talk?.arriving() ?? null;
      if (first !== null) {
        speak(first);
      }
      speak(line, { after: first !== null });
    }
    remember?.([line]);
  });
  useEffect(() => {
    const due = when && !saidOnArrival.has(line) && line !== heldBack.current;
    if (due) {
      prepare(line);
    }
    const id = due
      ? window.setTimeout(() => {
          sayNow();
        }, delay)
      : undefined;
    return () => {
      window.clearTimeout(id);
    };
  }, [line, delay, when]);
};
