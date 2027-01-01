import type { Feeling } from "@grasp-os/souls/draw";
import { Button } from "@grasp-os/ui/components/button";
import { announce } from "@grasp-os/ui/lib/utils";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { ReactNode, RefObject } from "react";

import { wait } from "../onboarding/pixel-cursor.tsx";
import { readingSeconds } from "../onboarding/setup.ts";
import { inLab, interviewRecorder } from "./api.ts";
import { Foot } from "./foot.tsx";
import { InHeader } from "./frame.tsx";
import { pointAt } from "./guide-points.ts";
import type { Point } from "./guide-points.ts";
import {
  guideDone,
  guideForget,
  guideHeld,
  guideSays,
  guideStarts,
} from "./guide-said.ts";
import { isHeld, keepNow, progressNow, update } from "./kept.ts";
import { warmAgent } from "./live.ts";
import {
  forgetWarmConversation,
  loopCompany,
  loopFirstName,
  warmConversation,
} from "./loop.ts";
import { hangUp, reachMic } from "./mic.ts";
import {
  prepare,
  prepareSentences,
  say,
  sayInPieces,
  soundIsOn,
  stopSpeaking,
  unlockAudio,
} from "./speech.ts";
import type { Voicing } from "./speech.ts";
import { NARROW, stephen } from "./stage/stephen.ts";
import type { Watched } from "./stage/stephen.ts";

// The guide before the first question: Stephen says hello, and in four short
// lines how this goes, once, after they agreed and before he asks anything.
// It plays by itself. He turns to each thing he tells about, and it lights up
// where it stands (guide-points.ts); his words come in beside him as they do
// in the talk after it. At the end he asks whether they are ready, and their
// press starts the talk; a press on "Skip intro" does so at once. Everything
// works meanwhile: in another language he says the step he is on again in it,
// and paused, he goes on from it. Seen once on this device for this link, and
// never once anything is said.

/** What he tells, in order. */
const spots = ["hello", "answer", "transcript", "time", "ready"] as const;
type Spot = (typeof spots)[number];

/** How he tells it: what lights up, what he turns to, and what he feels. */
const tells: Record<
  Spot,
  {
    point: Point | null;
    looks: Watched | null;
    under?: Watched;
    feels: Feeling;
  }
> = {
  hello: { point: null, looks: null, feels: "happy" },
  answer: {
    point: "answer",
    looks: { x: 0, y: 0.9, on: 0.45 },
    feels: "curious",
  },
  transcript: {
    point: "transcript",
    looks: { x: 0.85, y: 0, on: 0.8 },
    // On a phone its button is at the top, before him.
    under: { x: -0.8, y: -0.8, on: 0.8 },
    feels: "shy",
  },
  time: {
    point: "time",
    looks: { x: 0.95, y: -0.8, on: 0.8 },
    under: { x: 0.7, y: -0.8, on: 0.8 },
    feels: "proud",
  },
  ready: { point: null, looks: null, feels: "happy" },
};

/**
 * Their press that ends the guide, "I'm ready" or "Skip intro": the
 * conversation starts on it, never by itself. Made afresh as each walk
 * starts; pressed while he still speaks, it cuts that short.
 */
let ready = Promise.withResolvers<boolean>();
const pressReady = (): void => {
  // Their press is what lets his voice and the microphone be had: both are asked for on it, not
  // once the conversation opens a moment later, where the browser may no longer allow it. So is
  // the audio a research recording they agreed to runs in.
  unlockAudio();
  interviewRecorder().prime();
  if (progressNow().mode === "talk") {
    void reachMic();
  }
  // The conversation is asked of core now, while he says "Great, let's get started": it is there
  // as he ends, and nothing is held for whoever never presses (core holds its minutes once asked).
  warmConversation();
  stopSpeaking();
  ready.resolve(true);
};

const styles = stylex.create({
  // Before what else is in the header, where it stands clear of the minutes,
  // and able to shrink and wrap on narrow screens without covering another control.
  skip: { order: -1, flexShrink: 1, minWidth: 0 },
});

// ---- Once ----------------------------------------------------------------------------------

const listeners = new Set<() => void>();
const told = () => {
  for (const listener of listeners) {
    listener();
  }
};

/** Where this browser keeps that the guide was shown. */
const guidedKey = "grasp.interview.guided";

let guidedThisVisit = false;
let guidedInLab = false;
/** The step the guide reached on this visit: a language change opens the page again, and it goes on from there. */
let reachedThisVisit = 0;

const guidedNow = (): boolean => {
  if (!isHeld()) {
    return true;
  }
  if (inLab()) {
    return guidedInLab;
  }
  try {
    return localStorage.getItem(guidedKey) !== null;
  } catch {
    // Nothing can be kept here: shown, and not again for as long as the page stays.
    return guidedThisVisit;
  }
};

const setGuided = (on: boolean): void => {
  reachedThisVisit = 0;
  if (inLab()) {
    guidedInLab = on;
    told();
    return;
  }
  guidedThisVisit = on;
  try {
    if (on) {
      localStorage.setItem(guidedKey, "1");
    } else {
      localStorage.removeItem(guidedKey);
    }
  } catch {
    // Kept for this visit only.
  }
  told();
};

// A new invitation gets its own introduction. Saved conversation lines
// already prevent a replay on resume, without persisting an invitation ID.
export const resetLabGuide = (): void => {
  guidedInLab = false;
  reachedThisVisit = 0;
  guideForget();
};

/** The guide shows again (the dev jump's start and guide). */
export const forgetGuided = (): void => {
  setGuided(false);
  // Shown again from the start: none of what he said the time before stands in the transcript.
  guideForget();
};

/** Whether they went through the guide on this link here. */
export const useGuided = (): boolean =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    guidedNow,
    () => true
  );

// ---- Words -------------------------------------------------------------------------------

/** How Stephen sounds in the guide: its lines are fetched ahead in it, so they must match. */
export const guideVoicing: Voicing = { tone: "warm, relaxed" };

/**
 * What Stephen says at the guide's first step, greeting them by name: also
 * fetched ahead while they read the start (page.tsx), so it is heard the
 * moment they agree.
 */
export const useGuideOpening = (name: string, company: string): string => {
  const { t } = useLingui();
  const hello =
    name === ""
      ? t`Hey, great to have you here.`
      : t`Hey ${name}, great to have you here.`;
  // Who he is, that he is an AI, and why he is here, said once.
  const who =
    company === ""
      ? t`I’m Stephen, an AI interviewer from Grasp. I’d love to hear how your work really goes.`
      : t`I’m Stephen, an AI interviewer from Grasp. I’d love to hear how your work at ${company} really goes.`;
  return `${hello} ${who}`;
};

/** What he says at each step, greeting them by name. */
const useGuideWords = (name: string, company: string): Record<Spot, string> => {
  const { t } = useLingui();
  const talk = t`Just talk to me like you would to a colleague.`;
  return {
    hello: useGuideOpening(name, company),
    // A research interview is spoken only.
    answer: inLab() ? talk : `${talk} ${t`Rather type? That’s fine too.`}`,
    transcript: t`What we say ends up here. If a word is wrong, you can fix it.`,
    time: t`We have twenty minutes at most. Need a break? Just click on me.`,
    ready: t`There are no wrong answers. Shall we?`,
  };
};

// ---- The walk ----------------------------------------------------------------------------

/** Without sound, how much longer than saying it a step stands: read, with what it is about lit. */
const readMoreShare = 1.6;

/** How long a step may last at most, however its line is said: it never hangs. */
const longestMs = (spoken: string): number =>
  4000 + spoken.split(/\s+/u).length * 520;

/** The breath between two steps. */
const apartMs = 700;

/** Waits `ms`, or less when the walk stops; never throws. */
const pause = async (ms: number, signal: AbortSignal): Promise<void> => {
  try {
    await wait(ms, signal);
  } catch {
    // Stopped: the walk goes no further.
  }
};

/** Resolves when `promise` does, or when `signal` aborts, whichever comes first. */
const orGone = async (
  promise: Promise<unknown>,
  signal: AbortSignal
): Promise<void> => {
  const gone = Promise.withResolvers<null>();
  signal.addEventListener(
    "abort",
    () => {
      gone.resolve(null);
    },
    { once: true }
  );
  await Promise.race([promise, gone.promise]);
};

/** Done with the guide: the minutes count from here, not from the yes. */
const guidedNowOn = (): void => {
  setGuided(true);
  const at = Date.now();
  update((was) =>
    was.lines.length === 0 ? { ...was, startedAt: at, seenAt: at } : was
  );
  keepNow();
};

/** He turns to what he tells about, it lights up, and he feels as he says it. */
const tellsOf = (spot: Spot): void => {
  const { point, looks, under, feels } = tells[spot];
  const phone = window.innerWidth < NARROW;
  pointAt(point);
  stephen.watches(phone ? (under ?? looks) : looks);
  stephen.feels(feels);
  if (spot === "hello") {
    stephen.soon([
      0.3,
      () => {
        // The hand on the side he has room on.
        stephen.acts("wave", phone ? "R" : "L");
      },
    ]);
  }
};

interface Held {
  /** His one line as they press "I'm ready", as it stands now. */
  bridgeNow: RefObject<string>;
  wordsNow: RefObject<Record<Spot, string>>;
  /** Tells which step it is on now. */
  onMoved: (at: number) => void;
}

/** Says each step from the one it reached, until they are ready or `signal` stops it. */
const tellAll = async (
  { wordsNow, onMoved }: Held,
  signal: AbortSignal
): Promise<void> => {
  let skipped = false;
  const pressed = async (): Promise<void> => {
    await ready.promise;
    skipped = true;
  };
  for (let place = reachedThisVisit; place < spots.length; place += 1) {
    const spot = spots[place] ?? "ready";
    reachedThisVisit = place;
    onMoved(place);
    tellsOf(spot);
    const spoken = wordsNow.current[spot];
    const next = spots[place + 1];
    if (next !== undefined) {
      prepareSentences(wordsNow.current[next], guideVoicing);
    }
    // Into the transcript as he says it.
    guideSays(place, spoken);
    if (!soundIsOn()) {
      announce(spoken);
    }
    const ended = async (): Promise<void> => {
      await Promise.all([
        // Said a sentence at a time, each its own clip, the first heard as soon as it is ready; or as
        // long as it may take at most: a voice that never ends never holds the walk.
        Promise.race([
          sayInPieces(spoken, guideVoicing, { done: true }).over,
          pause(longestMs(spoken), signal),
        ]),
        // Without sound it is read, not heard: that takes longer than saying it.
        pause(
          soundIsOn() ? 0 : readingSeconds(spoken) * readMoreShare * 1000,
          signal
        ),
      ]);
      if (next !== undefined) {
        await pause(apartMs, signal);
      }
    };
    // oxlint-disable-next-line no-await-in-loop -- one step after the other, as he says them
    await orGone(Promise.race([ended(), pressed()]), signal);
    if (signal.aborted) {
      return;
    }
    guideDone(place);
    if (skipped) {
      return;
    }
  }
};

/** The walk itself, a step at a time, until stopped; what he said stands where his voice stopped. */
const walks = (held: Held): (() => void) => {
  const stopper = new AbortController();
  const { signal } = stopper;
  // Through to its end: all he said stands as said.
  let through = false;
  const walk = async (): Promise<void> => {
    // What he said of other words goes; what he said of these stays, back from a pause.
    guideStarts(spots.map((spot) => held.wordsNow.current[spot]));
    ready = Promise.withResolvers<boolean>();
    await tellAll(held, signal);
    await orGone(ready.promise, signal);
    if (signal.aborted) {
      return;
    }
    pointAt(null);
    stephen.watches(null);
    stephen.feels("happy");
    const bridge = held.bridgeNow.current;
    guideSays(spots.length, bridge);
    // Said to its end before the conversation opens, so the two voices never overlap, nor his
    // reaches the microphone; the conversation asked ahead on the press is opened meanwhile.
    await orGone(
      Promise.race([
        say(bridge, guideVoicing),
        pause(longestMs(bridge), signal),
      ]),
      signal
    );
    if (signal.aborted) {
      return;
    }
    // Out of time, his line is cut: one still coming never starts once the guide is gone.
    stopSpeaking();
    guideDone(spots.length);
    through = true;
    guidedNowOn();
  };
  void walk();
  return () => {
    stopper.abort();
    pointAt(null);
    stephen.watches(null);
    // Through, his line was said or cut already: the conversation takes over.
    if (through) {
      return;
    }
    stopSpeaking();
    // Stopped part way (paused, or another language): his words stand where his voice stopped,
    // and the conversation asked ahead is let go of.
    guideHeld();
    forgetWarmConversation();
    hangUp();
  };
};

/** The walk, for as long as it stands. */
const Walk = ({ bridgeNow, wordsNow, onMoved }: Held): null => {
  useEffect(
    () => walks({ bridgeNow, wordsNow, onMoved }),
    [bridgeNow, wordsNow, onMoved]
  );
  return null;
};

/**
 * The guide, with the talk's own things round it: `children` is the box they
 * answer in, which stands at the foot until he asks whether they are ready.
 * Once through, it starts the conversation.
 */
export const Guide = ({ children }: { children: ReactNode }) => {
  const { t, i18n } = useLingui();
  const words = useGuideWords(loopFirstName(), loopCompany());
  const bridge = t`Great, let’s get started.`;
  const bridgeNow = useRef(bridge);
  // Read by the walk as it goes: the words as they stand now.
  const wordsNow = useRef(words);
  useEffect(() => {
    bridgeNow.current = bridge;
    wordsNow.current = words;
  });
  // What the conversation needs is fetched while he shows round: his line as they press, and the
  // voice's own code, so it opens as soon as it can.
  useEffect(() => {
    prepare(bridge, guideVoicing);
    warmAgent();
  }, [bridge]);
  const [at, setAt] = useState(() => reachedThisVisit);
  const [pressed, setPressed] = useState(false);
  const press = () => {
    setPressed(true);
    pressReady();
  };
  return (
    <>
      {/* Again from the step it is on when the language changes, so he says it in the new one. */}
      <Walk
        bridgeNow={bridgeNow}
        key={i18n.locale}
        onMoved={setAt}
        wordsNow={wordsNow}
      />
      {pressed || spots[at] === "ready" ? null : (
        <InHeader>
          <Button onClick={press} size="sm" style={styles.skip} variant="ghost">
            {t`Skip intro`}
          </Button>
        </InHeader>
      )}
      {spots[at] === "ready" ? (
        <Foot name="ready">
          <Button disabled={pressed} onClick={press}>
            {t`I’m ready`}
          </Button>
        </Foot>
      ) : (
        <Foot name="answer">{children}</Foot>
      )}
    </>
  );
};
