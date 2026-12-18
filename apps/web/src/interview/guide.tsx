import type { Interviewer } from "@grasp-os/shared/onboarding";
import { fadeIn, visuallyHidden } from "@grasp-os/ui/lib/styles";
import {
  colors,
  duration,
  media,
  radius,
  space,
} from "@grasp-os/ui/lib/tokens.stylex";
import { useLingui } from "@lingui/react/macro";
import * as stylex from "@stylexjs/stylex";
import { use, useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { RefObject } from "react";

import { isStill, wait } from "../onboarding/pixel-cursor.tsx";
import { readingSeconds } from "../onboarding/setup.ts";
import { startLight } from "./guide-light.ts";
import {
  guideDone,
  guideForget,
  guideHeld,
  guideSays,
  guideStarts,
} from "./guide-said.ts";
import {
  keepNow,
  isHeld,
  progressNow,
  update,
  useInterviewer,
} from "./kept.ts";
import { warmAgent } from "./live.ts";
import {
  forgetWarmConversation,
  loopCompany,
  loopFirstName,
  warmConversation,
} from "./loop.ts";
import { hangUp, reachMic } from "./mic.ts";
import { OrbWords, StephenOrb } from "./orb.tsx";
import { primeRecording } from "./research-audio.ts";
import {
  prepare,
  prepareSentences,
  say,
  sayInPieces,
  soundIsOn,
  stopSpeaking,
  unlockAudio,
  useSaying,
} from "./speech.ts";
import type { Voicing } from "./speech.ts";
import { RoomOpening } from "./stephen-spot.tsx";

// The guide plays before the first question on each fresh start.
// Stephen introduces himself after the letter unfolds into the answer box.
// Once the box is visible, the guide highlights each available control in
// turn (guide-light.ts). Changing language repeats the current step in it.
// At the end he waits for "I'm ready" before starting the conversation.

/** What the guide shows, in order: the control each step is about. */
// Talking, then the two levers in the voice box that go with it, typing instead and muting
// (Ruben: say and show them); a step whose control isn't on the screen (they type already) is passed.
const spots = [
  "answer",
  "type",
  "mute",
  "language",
  "transcript",
  "pause",
  "ready",
] as const;
type Spot = (typeof spots)[number];

/** Where each step points; the last goes back to where they start. */
const targetOf: Record<Spot, string> = {
  answer: '[data-guide="answer"]',
  type: '[data-guide="type"]',
  mute: '[data-guide="mute"]',
  language: '[data-guide="language"]',
  transcript: '[data-guide="transcript"]',
  pause: '[data-guide="pause"]',
  ready: '[data-guide="ready"]',
};

/**
 * The press on his orb, "I'm ready", that ends the guide: the conversation
 * starts on it, never by itself (Ruben: the orb is the button; press it and
 * off we go). Made afresh as each walk starts; pressed while he still says
 * his last line, it cuts that short.
 */
let ready = Promise.withResolvers<boolean>();
const pressReady = (): void => {
  // Their press is what lets his voice and the microphone be had: both are asked for on it, not
  // once the conversation opens a moment later, where the browser may no longer allow it. So is
  // the audio a research recording they agreed to runs in.
  unlockAudio();
  primeRecording();
  if (progressNow().mode === "talk") {
    void reachMic();
  }
  // The conversation is asked of core now, while he says "Great, let's get started": it is there
  // as he ends, and nothing is held for whoever never presses (core holds its minutes once asked).
  warmConversation();
  stopSpeaking();
  ready.resolve(true);
};

/** From this wide the transcript stands beside the stage (matches talk-room.tsx). */
const beside = "@media (min-width: 64rem)";
/** Too low for the two under each other: side by side already where there is any width. */
const low = "@container interview (max-height: 47.5rem)";

const styles = stylex.create({
  // The spotlight over the whole window: seen, never pressed, never read out.
  light: {
    position: "fixed",
    inset: 0,
    width: "100vw",
    height: "100svh",
    zIndex: 3,
    pointerEvents: "none",
    display: { default: "block", [media.forcedColors]: "none" },
  },
  // His orb, and at the last step the button it becomes: it comes a touch closer under the pointer.
  orbHolder: {
    position: "relative",
    display: "grid",
    placeItems: "center",
    borderRadius: "50%",
    transitionProperty: { default: "transform", [media.reducedMotion]: "none" },
    transitionDuration: duration.ui,
    transitionTimingFunction: duration.ease,
  },
  orbOffered: {
    transform: {
      default: null,
      [media.hover]: { default: null, ":hover": "scale(1.03)" },
      ":active": "scale(0.98)",
    },
  },
  // The press itself: the whole orb, round, unseen but for the keyboard's ring.
  orbPress: {
    position: "absolute",
    inset: 0,
    padding: 0,
    borderWidth: 0,
    borderRadius: "50%",
    backgroundColor: "transparent",
    cursor: { default: "pointer", ":disabled": "default" },
    outline: { default: "none", ":focus-visible": `2px solid ${colors.ring}` },
    outlineOffset: "6px",
  },
  // Offered, the press takes in the words at his feet.
  orbPressWorded: { insetBlockEnd: "-2rem", borderRadius: radius["2xl"] },
  // His breath while he waits to be pressed, on a box of its own, so the pointer's touch still shows.
  orbBreath: {
    display: "grid",
    placeItems: "center",
    animationName: {
      default: stylex.keyframes({
        "0%": { transform: "scale(1)" },
        "50%": { transform: "scale(1.02)" },
        "100%": { transform: "scale(1)" },
      }),
      [media.reducedMotion]: "none",
    },
    animationDuration: "2400ms",
    animationIterationCount: "infinite",
    animationTimingFunction: "ease-in-out",
  },
  // Pressed: he answers it at once, a quick swell and back, as if to say "let's go".
  orbGo: {
    animationName: {
      default: stylex.keyframes({
        "0%": { transform: "scale(1)" },
        "30%": { transform: "scale(1.14)" },
        "60%": { transform: "scale(0.98)" },
        "100%": { transform: "scale(1)" },
      }),
      [media.reducedMotion]: "none",
    },
    animationDuration: duration.open,
    animationIterationCount: 1,
    animationTimingFunction: duration.ease,
  },
  // A second ring, a beat after the first and further out: the "boom" of it.
  orbRingLater: {
    animationDelay: "50ms",
    animationDuration: duration.ui,
    animationFillMode: "backwards",
  },
  // The ring that leaves him as it is pressed, in his mint pixels, and fades as it goes out.
  orbRing: {
    position: "absolute",
    inset: 0,
    borderRadius: "50%",
    borderWidth: "3px",
    borderStyle: "dotted",
    borderColor: colors.mint,
    pointerEvents: "none",
    opacity: 0,
    animationName: {
      default: stylex.keyframes({
        "0%": { opacity: 1, transform: "scale(0.96)" },
        "100%": { opacity: 0, transform: "scale(1.45)" },
      }),
      [media.reducedMotion]: "none",
    },
    animationDuration: duration.ui,
    animationIterationCount: 1,
    animationTimingFunction: duration.ease,
  },
  // Where the light's colours are read from, as they stand in light or dark: the outline in the
  // system's mint, and the rest of the window dimmed with its shade behind a dialog.
  paint: {
    display: "none",
    color: colors.mint,
    backgroundColor: colors.dialogScrim,
  },
  hint: {
    position: "absolute",
    // Leave room for the microphone tooltip if the pointer lands on it.
    insetBlockEnd: { default: space["10"], [low]: space["2"] },
    pointerEvents: "none",
    insetInline: space["3"],
    zIndex: 4,
    width: "fit-content",
    marginInline: "auto",
    paddingInline: space["4"],
    paddingBlock: space["2"],
    backgroundColor: colors.background,
    color: colors.foreground,
    borderRadius: radius.xl,
    textAlign: "center",
    textWrap: "balance",
    fontSize: "14px",
    fontWeight: 500,
    lineHeight: "20px",
  },
  // While typing on a stacked phone, TalkRoom's Asked already prints the guide
  // line right under Stephen. Keep the h1 for screen readers without printing
  // a second pill over it.
  hintHiddenStacked: {
    width: {
      default: 1,
      [beside]: "fit-content",
      [low]: { default: 1, [media.sm]: "fit-content" },
    },
    height: {
      default: 1,
      [beside]: "auto",
      [low]: { default: 1, [media.sm]: "auto" },
    },
    paddingInline: {
      default: 0,
      [beside]: space["4"],
      [low]: { default: 0, [media.sm]: space["4"] },
    },
    paddingBlock: {
      default: 0,
      [beside]: space["2"],
      [low]: { default: 0, [media.sm]: space["2"] },
    },
    overflow: {
      default: "hidden",
      [beside]: "visible",
      [low]: { default: "hidden", [media.sm]: "visible" },
    },
    clipPath: {
      default: "inset(50%)",
      [beside]: "none",
      [low]: { default: "inset(50%)", [media.sm]: "none" },
    },
    whiteSpace: {
      default: "nowrap",
      [beside]: "normal",
      [low]: { default: "nowrap", [media.sm]: "normal" },
    },
  },
  // Progress dots fit below the hint only on a full-height desktop stage.
  steps: {
    position: "absolute",
    insetBlockEnd: space["3"],
    insetInline: 0,
    display: {
      default: "none",
      "@media (min-width: 64rem)": "flex",
      "@container interview (max-height: 47.5rem)": "none",
    },
    justifyContent: "center",
    gap: "6px",
  },
  step: {
    width: "6px",
    height: "6px",
    backgroundColor: colors.border,
    transitionProperty: {
      default: "background-color",
      [media.reducedMotion]: "none",
    },
    transitionDuration: duration.open,
  },
  stepOn: { backgroundColor: colors.mint },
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
/** The step the guide reached on this visit: a language change opens the page again, and it goes on from there. */
let reachedThisVisit = 0;

const guidedNow = (): boolean => {
  if (!isHeld()) {
    return true;
  }
  try {
    return localStorage.getItem(guidedKey) !== null;
  } catch {
    // Nothing can be kept here: shown, and not again for as long as the page stays.
    return guidedThisVisit;
  }
};

const setGuided = (on: boolean): void => {
  guidedThisVisit = on;
  reachedThisVisit = 0;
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
export const guideVoicing = (speaker: Interviewer): Voicing => ({
  speaker,
  tone: "warm, relaxed",
});

/**
 * What Stephen says at the guide's first step, greeting them by name: also
 * fetched ahead while they read the start (page.tsx), so it is heard the
 * moment they agree.
 */
export const useGuideOpening = (name: string, company: string): string => {
  const { t } = useLingui();
  // Who he is and why he's here, said once, now (Ruben: not again as the conversation starts).
  const at = company === "" ? t`your company` : company;
  const hello =
    name === ""
      ? t`Hey, great to have you here. I'm Stephen, an AI interviewer working for Grasp. I'm here to look at how work gets done at ${at}, together with you.`
      : t`Hey ${name}, great to have you here. I'm Stephen, an AI interviewer working for Grasp. I'm here to look at how work gets done at ${at}, together with you.`;
  return `${hello} ${t`First, let me quickly show you how everything works. You can just talk to me like you would to a colleague.`}`;
};

/** Each step: the short line on screen, and what Stephen says round it, greeting them by name. */
const useGuideWords = (
  name: string,
  company: string
): Record<Spot, { shown: string; spoken: string }> => {
  const { t } = useLingui();
  const opening = useGuideOpening(name, company);
  return {
    answer: {
      shown: t`Just talk, as you would to a colleague.`,
      spoken: opening,
    },
    // Where on the screen, said out loud: a lit button alone didn't draw the eye (the owner's test,
    // 2026-12-05).
    type: {
      shown: t`Rather type? Press here.`,
      spoken: t`Rather type? Click the button marked at the bottom of your screen, and you can write your answers instead. Both work just as well.`,
    },
    mute: {
      shown: t`Mute your microphone for a moment.`,
      spoken: t`And with the button right next to it, you mute your microphone for a moment, whenever you need to.`,
    },
    language: {
      shown: t`Switch languages anytime.`,
      spoken: t`Up here you’ll see a few buttons. With this one, you can switch languages anytime, even right in the middle of our conversation. Whatever’s easiest for you to speak in.`,
    },
    transcript: {
      shown: t`Everything we say, right here to read back.`,
      spoken: t`Here’s the transcript. You can read everything back, correct a word, or remove anything you’d rather leave out.`,
    },
    pause: {
      shown: t`Need a break? Click on me.`,
      spoken: t`Need a quick break? Just click on me—and we’ll pick up right where we left off. Click on me again to carry on.`,
    },
    ready: {
      shown: t`That’s it. No wrong answers.`,
      spoken: t`So, that’s pretty much it in a nutshell. There really are no wrong answers—we’re just having a quick chat about what your day-to-day looks like, to see where things could be smarter or easier. Press me whenever you’re ready.`,
    },
  };
};

// ---- The walk ----------------------------------------------------------------------------

/** Without sound, how much longer than saying it a step stands: read, with its control lit. */
const readMoreShare = 1.6;

/** The control a step is about, when this window shows it: a phone, or typing, may not show every one. */
const targetOn = (spot: Spot): Element | null => {
  // The transcript is lit itself, or on a phone the button that opens it: whichever shows.
  for (const element of document.querySelectorAll(targetOf[spot])) {
    const rect = element.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      return element;
    }
  }
  return null;
};

/** How long a step may last at most, however its line is said: it never hangs. */
const longestMs = (spoken: string): number =>
  4000 + spoken.split(/\s+/u).length * 520;

/** How long, at least, a control stays lit once he has told about it. */
const restMs = 900;
/** The breath between two steps. */
const apartMs = 380;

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

interface Held {
  /** His one line as they press "I'm ready", as it stands now. */
  bridgeNow: RefObject<string>;
  canvas: RefObject<HTMLCanvasElement | null>;
  paint: RefObject<HTMLSpanElement | null>;
  wordsNow: RefObject<Record<Spot, { shown: string; spoken: string }>>;
  /** Where the walk is, as far as it went before: read as it starts. */
  atNow: RefObject<number>;
  /** Tells which step it is on now. */
  onMoved: (at: number) => void;
  speaker: Interviewer;
  setAt: (at: number) => void;
}

/**
 * The walk itself, a step at a time, from where it is: drawn nothing of its
 * own. Started afresh, from the step it is on, in another language.
 */
const Walk = ({
  bridgeNow,
  canvas,
  paint,
  wordsNow,
  atNow,
  onMoved,
  speaker,
  setAt,
}: Held) => {
  useEffect(() => {
    const drawn = canvas.current;
    if (drawn === null) {
      return () => {
        stopSpeaking();
      };
    }
    const stopper = new AbortController();
    const { signal } = stopper;
    const light = startLight(
      drawn,
      () => {
        if (paint.current === null) {
          return { mark: "", shade: "" };
        }
        const { color, backgroundColor } = getComputedStyle(paint.current);
        return { mark: color, shade: backgroundColor };
      },
      isStill()
    );
    const voicing = guideVoicing(speaker);
    // Through to its end: all he said stands as said.
    let through = false;
    const walk = async (): Promise<void> => {
      // What he said of other words goes; what he said of these stays, back from a pause.
      guideStarts(spots.map((spot) => wordsNow.current[spot].spoken));
      ready = Promise.withResolvers<boolean>();
      for (let place = atNow.current; place < spots.length; place += 1) {
        const spot = spots[place] ?? "ready";
        let target = targetOn(spot);
        if (target === null && spot !== "ready") {
          continue;
        }
        onMoved(place);
        setAt(place);
        if (spot === "answer" || spot === "ready") {
          // His welcome lights nothing: the spotlight starts at typing instead, the first
          // control he names (the owner's test, 2026-12-05). His orb is what to press at the
          // end: no outline goes round it.
          target = null;
        }
        const { spoken } = wordsNow.current[spot];
        const next = spots[place + 1];
        if (next !== undefined) {
          prepareSentences(wordsNow.current[next].spoken, voicing);
        }
        // Into the transcript as he says it.
        guideSays(place, spoken);
        // Said a sentence at a time, each its own clip, the first heard as soon as it is ready; or as
        // long as it may take at most: a voice that never ends never holds the walk.
        const said = Promise.race([
          sayInPieces(spoken, voicing, { done: true }).over,
          pause(longestMs(spoken), signal),
        ]);
        // The control he tells about lights up where it is: nothing travels to it.
        light.aim(target);
        // Without sound it is read, not heard: longer than it takes to say, so the words and the
        // control lit can both be taken in (steps went by too fast to read, 2026-11-29).
        const reading = soundIsOn()
          ? 0
          : readingSeconds(spoken) * readMoreShare * 1000;
        const ended = async (): Promise<void> => {
          await Promise.all([
            said,
            pause(restMs, signal),
            pause(reading, signal),
          ]);
          await pause(apartMs, signal);
        };
        // oxlint-disable-next-line no-await-in-loop -- one step after the other, as he says them
        await orGone(
          spot === "ready" ? Promise.race([ended(), ready.promise]) : ended(),
          signal
        );
        if (signal.aborted) {
          return;
        }
        guideDone(place);
      }
      // His orb waits to be pressed. Pressed, it answers ("boom": a swell, a ring of his mint)
      // and he says his one line, "Great, let's get started", in the transcript too; only then
      // does the conversation take over, so it never jumps straight into the first question
      // (Ruben: it should feel enthusiastic, then genuine).
      await orGone(ready.promise, signal);
      if (signal.aborted) {
        return;
      }
      light.aim(null);
      const bridge = bridgeNow.current;
      guideSays(spots.length, bridge);
      // Said to its end before the conversation opens, so the two voices never overlap, nor his
      // reaches the microphone; the conversation asked ahead on the press is opened meanwhile.
      await orGone(
        Promise.race([say(bridge, voicing), pause(longestMs(bridge), signal)]),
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
      light.stop();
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
  }, [canvas, paint, wordsNow, atNow, onMoved, speaker, setAt, bridgeNow]);
  return null;
};

/**
 * His orb, one all along, so it never starts over as it becomes the button: at the last step
 * (`offered`) it breathes, says "I'm ready" on its middle and takes a press anywhere on it;
 * pressed, it swells and back, a ring of his mint leaves it, and its words go.
 */
export const ReadyOrb = ({
  offered,
  pressed,
  speaking,
  onPress,
  onPause,
}: {
  offered: boolean;
  pressed: boolean;
  speaking: boolean;
  onPress: () => void;
  /** Before the last step, pressing him pauses, as it does in the conversation. */
  onPause?: (() => void) | undefined;
}) => {
  const { t } = useLingui();
  return (
    <div
      // The guide's light finds him here as it tells that pressing him pauses.
      data-guide="pause"
      {...stylex.props(
        styles.orbHolder,
        (offered || onPause !== undefined) && styles.orbOffered,
        pressed && styles.orbGo
      )}
    >
      <span {...stylex.props(offered && !pressed && styles.orbBreath)}>
        <StephenOrb
          doing={!speaking && !pressed ? "idle" : "speaking"}
          step="guide"
        />
      </span>
      {!offered && onPause !== undefined ? (
        <button
          aria-label={t`Pause`}
          onClick={onPause}
          type="button"
          {...stylex.props(styles.orbPress)}
        />
      ) : null}
      {offered ? (
        <>
          <OrbWords gone={pressed}>{t`I’m ready`}</OrbWords>
          {pressed ? (
            <>
              <span aria-hidden="true" {...stylex.props(styles.orbRing)} />
              <span
                aria-hidden="true"
                {...stylex.props(styles.orbRing, styles.orbRingLater)}
              />
            </>
          ) : null}
          <button
            aria-label={t`I’m ready`}
            data-guide="ready"
            disabled={pressed}
            onClick={onPress}
            type="button"
            {...stylex.props(styles.orbPress, styles.orbPressWorded)}
          />
        </>
      ) : null}
    </div>
  );
};

/**
 * The guide, on the stage in the questions' place, with his orb and the
 * outline over the window. It plays by itself and, once through, starts
 * the conversation.
 */
export const Guide = ({
  onPause,
  typing = false,
}: {
  /** They press his orb before the last step: it pauses, as it does in the conversation. */
  onPause?: (() => void) | undefined;
  /** Typing mode: on stacked phone viewports TalkRoom's Asked already shows the line. */
  typing?: boolean;
}) => {
  const { t, i18n } = useLingui();
  const opening = use(RoomOpening);
  const words = useGuideWords(loopFirstName(), loopCompany());
  const speaker = useInterviewer();
  const bridge = t`Great, let’s get started.`;
  const bridgeNow = useRef(bridge);
  useEffect(() => {
    bridgeNow.current = bridge;
  });
  // What the conversation needs is fetched while he shows round: his line as they press, and the
  // voice's own code, so it opens as soon as it can.
  useEffect(() => {
    prepare(bridge, guideVoicing(speaker));
    warmAgent();
  }, [bridge, speaker]);
  const [at, setAt] = useState(() => reachedThisVisit);
  const canvas = useRef<HTMLCanvasElement>(null);
  const paint = useRef<HTMLSpanElement>(null);
  // Read by the walk as it goes: the words as they stand now, and where it is.
  const wordsNow = useRef(words);
  useEffect(() => {
    wordsNow.current = words;
  });
  const atNow = useRef(reachedThisVisit);

  const saying = useSaying();
  // His orb pressed as "I'm ready": it answers, then the conversation takes over.
  const [pressed, setPressed] = useState(false);
  const spot = spots[at] ?? "ready";
  const offered = spot === "ready";
  const step = at + 1;
  const total = spots.length;
  return (
    <>
      {/* Again from the step it is on when the language changes, so he says it in the new one. */}
      {opening ? null : (
        <Walk
          atNow={atNow}
          bridgeNow={bridgeNow}
          canvas={canvas}
          onMoved={(place) => {
            atNow.current = place;
            reachedThisVisit = place;
          }}
          key={i18n.locale}
          paint={paint}
          setAt={setAt}
          speaker={speaker}
          wordsNow={wordsNow}
        />
      )}
      <span ref={paint} {...stylex.props(styles.paint)} />
      <canvas aria-hidden="true" ref={canvas} {...stylex.props(styles.light)} />
      {/* His orb in the middle, as in the conversation after it: what he says is in the transcript.
          At the last step it is the button itself: press him, and off he goes. */}
      <ReadyOrb
        offered={offered}
        onPause={onPause}
        onPress={() => {
          setPressed(true);
          pressReady();
        }}
        pressed={pressed}
        speaking={saying !== null}
      />
      {opening ? null : (
        <>
          <span {...stylex.props(visuallyHidden)}>
            {t`Step ${step} of ${total}`}
          </span>
          <div aria-hidden="true" {...stylex.props(styles.steps)}>
            {spots.map((each, place) => (
              <span
                key={each}
                {...stylex.props(styles.step, place === at && styles.stepOn)}
              />
            ))}
          </div>
          <h1
            aria-live="polite"
            key={spot}
            {...stylex.props(
              offered
                ? visuallyHidden
                : [styles.hint, fadeIn, typing && styles.hintHiddenStacked]
            )}
          >
            {words[spot].shown}
          </h1>
        </>
      )}
    </>
  );
};
