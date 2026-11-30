import { interviewLimits } from "@grasp-os/shared/interview-links";
import type {
  FactTag,
  InterviewPhase,
  VoiceTag,
} from "@grasp-os/shared/interview-turn";
import type {
  VoiceAnswered,
  VoiceLine,
} from "@grasp-os/shared/interview-voice";
import { useSyncExternalStore } from "react";

import { readingSeconds } from "../onboarding/setup.ts";
import { answerMeter } from "./answer-meter.ts";
import type { Measured } from "./answer-meter.ts";
import { answerVoice, isRefused } from "./api.ts";
import type { Refused } from "./api.ts";
import type { DotSign } from "./dot-signs.ts";
import { openEar } from "./ear.ts";
import type { Ear } from "./ear.ts";
import {
  approveWhenKept,
  keepNow,
  kindNow,
  linkNow,
  progressNow,
  update,
} from "./kept.ts";
import { joinLive } from "./live.ts";
import type { AgentOpening, Live, LiveDoing, LiveSegment } from "./live.ts";
import {
  hangUp,
  micMuted,
  muteMic,
  reachMic,
  watchLevel,
  watchMute,
} from "./mic.ts";
import {
  afterTurn,
  approved,
  isReading,
  minutesAt,
  openingEvent,
  steered,
  ticked,
  withLine,
  withSpoken,
  withoutStranger,
} from "./progress.ts";
import { onFirstSound, setSound, stopSpeaking } from "./speech.ts";
import { questionOf } from "./spoken.tsx";
import { leadsIn } from "./summary-words.ts";
import type { LoopWords } from "./words.ts";

// The interview as it runs. It is one live conversation with Grasp's
// ElevenLabs agent (live.ts): ElevenLabs hears them and Stephen answers
// and speaks there, so he answers at once and they can talk over him.
// Their words show over the box as they are heard, and go into the
// transcript as each stretch is settled. Whoever can't or won't talk
// types to the same agent, in a conversation without sound: his answers
// come as text, and stand on the stage to be read. Core writes down what
// was said after each answer, from the conversation as the page heard it
// (`/api/interview/voice`); an answer it couldn't write down is asked
// with again at the next, and before the end.
//
// At the end he sums it up himself, in the conversation: that summary is
// the only one (the owner's ask, 2026-11-28). It stands on the stage as he
// says it, they agree with a button or put it right, and once he says
// goodbye and hangs up what was said is agreed as it stands. When the
// minutes are over he is told so, and sums up the same way (`timeIsUp`).
// What was said is kept with the interview (kept.ts); this is only the
// moment.
//
// Nothing goes on quietly in another way when the conversation can't be
// had. When core opens none, the bar at the top says why, as core said
// it; when it drops, that it dropped; when what they said can't be
// written down, that. Each with a way to try again where that can help.
//
// Every answer typed is measured from when it was sent
// (answer-meter.ts), and told on `window` as a `loopEventName` event, so
// tests can follow the conversation.

/** What stands in the bar at the top when the conversation can't go on, and whether trying again can help (`goOn`). */
export interface LoopTrouble {
  message: string;
  again: boolean;
}

/** What Stephen is doing, and what is on screen with it. */
export interface LoopState {
  /** Nothing yet, saying his line, waiting for their answer, or thinking about it. */
  doing: "idle" | "speaking" | "listening" | "thinking";
  /** His line on screen. */
  line: string;
  /** Which saying of a line this is: a new one lights up from `from` on. */
  saying: number;
  /** How much of the line was said before, and stands lit at once. */
  from: number;
  /** What they said since his last line, for the bubble over the box. */
  said: Said | null;
  /** They are talking right now. */
  talking: boolean;
  /** The sign beside him: what he is doing, or the little he feels. */
  sign: DotSign | null;
  /** The conversation can't go on: why, for the bar at the top, never as his line. */
  trouble: LoopTrouble | null;
  /**
   * His line as the session told it, ahead of his voice, which hasn't begun
   * in it yet: in the transcript already, but not to be seen there until he
   * says it.
   */
  ahead: string | null;
  /**
   * The summary he gives in the conversation (the agent's own, its one
   * summary): his line that sums it up, from the moment he begins it, and
   * whether he asked if it is right. Shown big on the stage in his place.
   */
  summary: {
    line: string;
    asked: boolean;
    /** Which saying of it this is: one more each time he sums up again or answers a change. */
    round: number;
    /**
     * His answer to a change they asked for, when he gave it without the whole summary again
     * ("I added it: … Is it right now?"): shown under the summary, which still stands.
     */
    update: string | null;
  } | null;
  /**
   * Their voice conversation couldn't be had, so it went on typed by itself
   * (the owner's ask: when voice fails, text takes over): said over the box,
   * until they talk again.
   */
  fellBack: boolean;
  /** A conversation is open: only then is it interview time (the clock, page.tsx). */
  joined: boolean;
}

/** What happens in the conversation, as it is told on `window` (`loopEventName`). */
export interface LoopEvent {
  measured: Measured;
}

/** The name of the event on `window` that tells each `LoopEvent`. */
export const loopEventName = "grasp:interview-loop";

/** What they said, with what Stephen marked in it, and whether it is still on its way. */
export interface Said {
  text: string;
  marks: { quote: string; tag: FactTag }[];
  waiting: boolean;
}

/** How long the pen shows beside him once he wrote something down. */
const penMs = 1400;
/** The shortest a line takes on screen, however short. */
const leastMs = 700;

/** The little he feels, by how he says a line. */
const feelings: Partial<Record<VoiceTag, DotSign>> = {
  "warm, relaxed": "smile",
  "interested, a little lighter": "aha",
  "amused, soft chuckle": "smile",
  warm: "smile",
  "warm, grateful": "heart",
};

const idle: LoopState = {
  doing: "idle",
  line: "",
  saying: 0,
  from: 0,
  said: null,
  talking: false,
  sign: null,
  trouble: null,
  ahead: null,
  summary: null,
  fellBack: false,
  joined: false,
};

let state: LoopState = idle;
const listeners = new Set<() => void>();

const set = (next: Partial<LoopState>): void => {
  state = { ...state, ...next };
  for (const listener of listeners) {
    listener();
  }
};

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};

/** The conversation, as the page shows it. */
export const useLoop = (): LoopState =>
  useSyncExternalStore(subscribe, () => state);

let words: LoopWords | null = null;
/** Whether the conversation is on screen: nothing that comes back late does anything once it is not. */
let on = false;
let sayingCount = 0;
/** How he says the line on screen, and whether it asked something. */
let tone: VoiceTag | null = null;
let asked = false;
/** What trying again does, while the bar at the top offers it. */
let owed: (() => void) | null = null;
let unmeasure: (() => void) | null = null;
/** The language the last session was opened in: one opened in another goes on in that one. */
let sessionIn: string | null = null;

/** Tells whoever follows the conversation what happens in it. */
const announce = (event: LoopEvent): void => {
  window.dispatchEvent(new CustomEvent(loopEventName, { detail: event }));
};

const meter = answerMeter((answer) => {
  announce({ measured: answer });
});
const pause = async (ms: number): Promise<void> => {
  // oxlint-disable-next-line promise/avoid-new -- setTimeout has no promise form in browsers
  await new Promise<void>((resolve) => {
    window.setTimeout(resolve, ms);
  });
};

/** How long a line stands before he goes on: the time it takes to say it. */
export const sayingMs = (line: string): number =>
  Math.max(leastMs, readingSeconds(line) * 1000);

/** The sign for what he does now. */
const signFor = (doing: LoopState["doing"]): DotSign | null => {
  if (doing === "thinking") {
    return "thinking";
  }
  if (doing === "speaking") {
    return (tone === null ? undefined : feelings[tone]) ?? null;
  }
  if (doing === "listening") {
    return asked ? "question" : null;
  }
  return null;
};

/** What he does now, with its sign unless one is given. */
const show = (
  doing: LoopState["doing"],
  more: Partial<LoopState> = {}
): void => {
  state = { ...state, doing, ...more };
  set({ sign: more.sign === undefined ? signFor(doing) : more.sign });
};

/** He stops: what he says. */
const rest = (): void => {
  stopSpeaking();
};

/**
 * Since when the conversation couldn't go on: none of that is interview time. Once it can, or the
 * page leaves it, it counts as time away (`awayMs`), so the minutes left stand where they were.
 */
let heldSince: number | null = null;
/**
 * The conversation can't go on: why stands in the bar at the top, with a
 * way to try again (`again`) where that can help.
 */
const stuck = (message: string, again: (() => void) | null): void => {
  owed = again;
  heldSince ??= Date.now();
  set({ trouble: { message, again: again !== null } });
};

const unheld = (): void => {
  if (heldSince === null) {
    return;
  }
  const at = Date.now();
  const away = at - heldSince;
  heldSince = null;
  update((progress) =>
    progress.startedAt === null
      ? progress
      : {
          ...progress,
          awayMs: (progress.awayMs ?? 0) + away,
          seenAt: Math.max(progress.seenAt ?? 0, at),
        }
  );
};

/** Nothing stands in the bar any more. */
const unstuck = (): void => {
  owed = null;
  unheld();
  if (state.trouble !== null) {
    set({ trouble: null });
  }
};

/** They press "Try again" in the bar at the top: what couldn't be done is tried once more. */
export const goOn = (): void => {
  const retry = owed;
  if (!on || retry === null) {
    return;
  }
  unstuck();
  retry();
};

/** A pen beside him for a moment: he wrote something down. */
const wroteDown = (): void => {
  set({ sign: "pen" });
  window.setTimeout(() => {
    if (on && state.sign === "pen") {
      set({ sign: signFor(state.doing) });
    }
  }, penMs);
};

/** Their first name, as the page tells it (`setLoopName`). */
let firstName = "";

/** Their first name, as the page told it: the guide greets them by it. */
export const loopFirstName = (): string => firstName;

/** Whether they lead a team and tell about its work, not their own. */
let leads = false;

/** The company's name, as the page knows it: he says where he looks, in the guide. */
let company = "";
export const loopCompany = (): string => company;
export const setLoopCompany = (name: string | undefined): void => {
  company = (name ?? "").trim();
};

/** Who he talks to, by the name the page knows them by, and whether they lead their team. */
export const setLoopName = (name: string, lead = false): void => {
  firstName = name.trim();
  leads = lead;
};

/** His last question, while it waits for its answer: none once they answered it, or he asked none. */
const openQuestion = (): string | null => {
  const shown = progressNow().lines.filter(({ removed }) => removed !== true);
  const last = shown.at(-1);
  if (last?.from !== "stephen") {
    return null;
  }
  return questionOf(last.text)?.question ?? null;
};

/** The conversation that opens next is told to sum up at once: it was left once its minutes were over. */
let sumUpOnJoin = false;
/**
 * Why the next conversation opens mid-interview, when it is a switch: the language on screen, or
 * typing from now on. He goes on at once, in it, without a welcome back.
 */
let switching: "language" | "type" | null = null;
/** Whether he was told the minutes are over, in this conversation: once. */
let toldTimeUp = false;

/**
 * What the agent's first line and prompt are filled in with (its dynamic
 * variables): his opening, new or coming back, and their name. Without
 * a name the agent's own opening stands.
 */
const openingFor = (
  told: LoopWords,
  back: boolean,
  minutes: number
): AgentOpening => {
  const known = {
    ...(firstName === "" ? {} : { first_name: firstName }),
    // The minutes before this conversation: the agent counts its own on top.
    minutes_used: String(Math.floor(minutes)),
  };
  const switched = switching;
  switching = null;
  if (back && switched === "language") {
    // The question that was open is in the language before: he says he goes on in the new one,
    // and asks it again in it himself.
    return {
      variables: { opening: told.languageSwitched, ...known },
      note: told.languageNote,
    };
  }
  if (back && switched === "type") {
    const open = openQuestion();
    return {
      variables: { opening: open ?? told.welcomeBack, ...known },
      note: told.typedNote,
    };
  }
  if (back) {
    // His first line is the agent's own, `{{opening}}`: back, it asks only whether they're ready.
    // Back to one whose minutes were over, he goes straight on to sum it up.
    const summing = sumUpOnJoin;
    sumUpOnJoin = false;
    // The question that was open, asked again as he comes back: it stood on the stage before, and
    // "Ready to continue?" took its place (a simulated run, 2026-11-28).
    const open = summing ? null : openQuestion();
    if (open !== null) {
      return {
        variables: { opening: told.welcomeBackTo(open), ...known },
        note: told.backAskedNote,
      };
    }
    return {
      variables: { opening: told.welcomeBack, ...known },
      note: summing ? told.timeUpNote : told.backNote,
    };
  }
  return {
    variables:
      firstName === ""
        ? known
        : { opening: told.opening(firstName, leads), ...known },
    note: null,
  };
};

/** Where the interview stands, as core is told it with each call. */
const standingOf = (told: LoopWords) => {
  const link = linkNow();
  if (link === null) {
    return null;
  }
  // The clock moves on to this call first: the minutes core is told leave
  // out what was time away since the last one.
  const at = Date.now();
  update((progress) => ticked(progress, at));
  const now = progressNow();
  return {
    secret: link.secret,
    locale: told.locale,
    facts: now.facts
      .filter(({ out }) => out !== true)
      .map(({ id, tag, text }) => ({ id, tag, text })),
    phase: now.phase,
    minutes: minutesAt(now, at),
    adding: now.adding,
  };
};

/** The live conversation they are in, while there is one (live.ts). */
let live: Live | null = null;
/** The one being opened or held is without sound: they type, and his answers come as text. */
let liveTextOnly = false;
/** Its pass, kept after it is left until everything said in it is written down. */
let livePass: string | null = null;
/** What the session heard, kept with its pass, for core to write down from. */
let liveSaid: (() => VoiceLine[]) | null = null;
/** An answer couldn't be written down: what they said since `liveNoted` is still owed. */
let notesBehind = false;
/** The conversation being left, until what was said in it is written down or given up. */
let leaving: Promise<void> = Promise.resolve();
/** What they typed while no conversation was open: said to him once one is. */
let unsent: string[] = [];
/** Our own ear beside the session, for their words as they talk (`overhearLive`). */
let liveEar: Ear | null = null;
/** How many of their answers in the session are written down. */
let liveNoted = 0;
/** Their stretches still being heard, by ID: the words over the box. */
const liveHeard = new Map<string, string>();
/** What they typed before the conversation began (in the guide): said to him after his first line. */
let early: string[] = [];

/** What they typed in the guide stands over the box until it goes to him (it vanished, 2026-11-28). */
const showEarly = (): void => {
  if (early.length > 0) {
    set({ said: { text: early.join(" "), marks: [], waiting: true } });
  }
};

/** What they typed in the guide goes to him now, as their turn, once his first line is said. */
const flushEarly = (): void => {
  const session = live;
  if (early.length === 0 || session === null) {
    return;
  }
  const typed = early.join("\n");
  early = [];
  set({ said: null });
  update((progress) =>
    withLine(progress, {
      from: "person",
      text: typed,
      typed: true,
      at: Date.now(),
    })
  );
  // Told to him as what they typed before his question, never as its answer: "ok ready" was taken
  // for their job (a simulated run, 2026-11-29). He answers it if it asks something, then asks again.
  session.nudge(
    `While you showed them around, before your first question, they typed: "${typed.slice(0, 500)}". This is not the answer to your question. If it asks or tells you something, answer it in one short sentence, then ask your first question again. If it only says they are ready, just wait for their answer.`
  );
};

/** Where the conversation being joined began, in the interview's lines and facts: what a stranger said is from there on. */
let sessionFrom = { lines: 0, facts: 0 };
/** His next line is his first in this conversation: a transcript line of its own. */
let hisFirst = false;
/** The stretch of his being said now. */
let hisStretch: string | null = null;
/** Its words so far. */
let hisWords = "";
/** He said he sums it up (the agent's `part("readback")`): his next long line is the summary. */
let liveSumsUp = false;
/** A line of his this long that names itself a summary is one, also when he never said he goes to sum up. */
const unannouncedSummaryChars = 300;
/** A line of his this long, once he goes to sum it up, is the summary itself, not the words before it. */
const summaryChars = 160;

let liveMuting: (() => void) | null = null;
/** Keeps the level of their voice for the hill in the box, while in a session. */
let liveLevel: (() => void) | null = null;
/** Their sentences just said: they rest over the box a moment before they go to the transcript. */
let liveResting: string[] = [];
let liveRest: number | undefined;
/** Bumped as a session is joined or left: what comes of an older one counts for nothing. */
let liveCount = 0;

/** How long a sentence of theirs rests over the box once said, in ms. */
const restMs = 900;
/**
 * How fast his words come on the stage while he speaks in a session, in
 * characters a second of his voice: the session tells his text ahead of
 * his voice and not where his voice is in it, so his words follow the
 * voice as it is heard: on at the pace of speech while it sounds, barely
 * on in the breath between two sentences, so they neither run ahead of
 * him nor fall behind (the owner's ask, 2026-11-27).
 */
// 17 fell behind his voice by the end of a long line (Ruben, 2026-11-28: "a bit too slow").
const spokenCharsPerSecond = 20;
/** How much of that pace goes on while his voice is quiet, in a breath between words or sentences. */
const quietPace = 0.25;
/** How loud his voice must be to count as heard, 0 to 1, and how long it counts as heard after, in ms. */
const voicedLevel = 0.03;
const voicedHoldMs = 180;
/** When his voice began in the line on the stage; null while he doesn't speak. */
let liveSpokeAt: number | null = null;
/** How far his voice is in the line on the stage, in characters, and when that was last moved on. */
let liveReached = 0;
let liveTickAt = 0;
let liveHeardAt = -Infinity;
/** Whether his voice has begun in the line on the stage. */
let hisVoiced = false;
/** His line as told before his voice began in it: shown once it does. */
let hisUnseen: string | null = null;
let livePacing: number | undefined;

/** His words come on the stage at the pace of his voice as it is heard. */
const paceHis = (): void => {
  if (liveSpokeAt === null) {
    return;
  }
  const now = performance.now();
  const dt = Math.min(200, now - liveTickAt);
  liveTickAt = now;
  if ((live?.levels().his ?? 0) > voicedLevel) {
    liveHeardAt = now;
  }
  const pace = now - liveHeardAt < voicedHoldMs ? 1 : quietPace;
  liveReached += (dt / 1000) * spokenCharsPerSecond * pace;
  const at = Math.min(Math.floor(liveReached), state.line.length);
  if (at !== state.from) {
    set({ from: at });
  }
};

/** From `at` characters into the line on the stage, his words follow his voice on. */
const paceFrom = (at: number): void => {
  liveReached = at;
  liveTickAt = performance.now();
  liveHeardAt = liveTickAt;
};

/** His voice began (`true`) or stopped: his words follow it, or all stand. */
const paceLive = (speaks: boolean): void => {
  window.clearInterval(livePacing);
  livePacing = undefined;
  if (!speaks) {
    liveSpokeAt = null;
    return;
  }
  // Back to a line he had begun: on from where its words were.
  liveSpokeAt = performance.now();
  paceFrom(state.from);
  hisVoiced = true;
  if (hisUnseen !== null) {
    set({ line: hisUnseen, from: 0, ahead: null });
    hisUnseen = null;
  }
  livePacing = window.setInterval(paceHis, 60);
};

/** Where the line his marks go on stands: their last line. */
const lastAnswer = (): number =>
  progressNow().lines.findLastIndex(({ from }) => from === "person");

/** Their microphone in the session follows the box's mute; when that fails it stays as it was. */
const muteQuietly = async (session: Live, muted: boolean): Promise<void> => {
  try {
    await session.setMuted(muted);
  } catch {
    // As above.
  }
};

/**
 * His summary asks its answer, and the two buttons under it give it: their
 * microphone and our own ear rest until they choose to change something, so
 * talk around them never reaches him or the transcript.
 */
let summaryHeld = false;
/** They asked to change something in his summary: his next line answers it. */
let summaryChanging = false;
/** They agreed to his summary: nothing he says after it takes its place. */
let summaryAgreed = false;

/** Their microphone in the session: muted while they mute it, or while his summary waits for its answer. */
const micHeld = (): boolean => micMuted() || summaryHeld;

/** The summary's answer is waited for, or no longer: the microphone follows. */
const holdForSummary = (held: boolean): void => {
  summaryHeld = held;
  if (live !== null) {
    void muteQuietly(live, micHeld());
  }
};

/** What core wrote down after an answer: kept. */
const tookLive = (answered: VoiceAnswered): void => {
  liveNoted = answered.noted;
  const { turn } = answered;
  if (turn !== null) {
    const { facts, changes, phase } = turn;
    update((progress) =>
      afterTurn(
        progress,
        {
          facts,
          changes,
          phase,
          wants: progress.wants,
        },
        { answered: lastAnswer(), kind: kindNow() }
      )
    );
    if (facts.length > 0 && on) {
      wroteDown();
    }
  }
};

let liveNoting: Promise<void> | null = null;
let liveNoteOwed = false;
/** How long their answer is waited for, and how often, when the conversation as heard here doesn't hold it yet. */
const liveNoteWaitMs = 1500;
const liveNoteTries = 4;

/**
 * Core writes down what they said since the last answer noted: one call at
 * a time, as core asks, and once more when they said more meanwhile.
 */
const noteLive = async (): Promise<void> => {
  liveNoteOwed = true;
  if (liveNoting !== null) {
    await liveNoting;
    return;
  }
  // oxlint-disable-next-line no-use-before-define -- the run below
  liveNoting = notingLive();
  try {
    await liveNoting;
  } finally {
    liveNoting = null;
  }
};

/**
 * One answer written down, while one is owed: null once nothing more can
 * be. One that core couldn't write down stays owed (`notesBehind`):
 * `liveNoted` stands where it was, so the next request covers it.
 */
const noteOnce = async (waited: number): Promise<number | null> => {
  liveNoteOwed = false;
  const pass = livePass;
  const told = words;
  const standing = told === null ? null : standingOf(told);
  if (pass === null || standing === null) {
    return null;
  }
  const noted = liveNoted;
  const said = liveSaid?.() ?? [];
  const answered = await answerVoice({
    action: "answer",
    ...standing,
    pass,
    noted,
    // Only a new session is told what came before.
    before: [],
    said,
  });
  if (isRefused(answered)) {
    notesBehind = true;
    return null;
  }
  notesBehind = false;
  if (answered.noted === noted && waited < liveNoteTries) {
    // Their answer isn't heard here yet: a moment later.
    liveNoteOwed = true;
    await pause(liveNoteWaitMs);
    return waited + 1;
  }
  tookLive(answered);
  return 0;
};

/** Answers written down one after another, as long as one is owed. */
const notingLive = async (waited = 0): Promise<void> => {
  if (!liveNoteOwed) {
    return;
  }
  const next = await noteOnce(waited);
  if (next !== null) {
    await notingLive(next);
  }
};

/** How long after each try what was said is asked to be written down once more, in ms. */
const noteAgainMs = [800, 2000];

/**
 * Whether everything said in the conversation is written down. What
 * wasn't is asked for again, a moment apart: before the end and a new
 * conversation, neither of which may miss it.
 */
const written = async (): Promise<boolean> => {
  for (const wait of noteAgainMs) {
    if (!notesBehind) {
      return true;
    }
    // oxlint-disable-next-line no-await-in-loop -- backing off between tries
    await pause(wait);
    // oxlint-disable-next-line no-await-in-loop -- one try at a time
    await noteLive();
  }
  return !notesBehind;
};

/** Their words over the box: every stretch of theirs still being heard. */
const liveWords = (): string => [...liveHeard.values()].join(" ").trim();

/** What stands over the box: their sentences resting there, then what is still being heard. */
const showHeard = (): void => {
  const heard = [...liveResting, liveWords()]
    .filter((part) => part !== "")
    .join(" ");
  set({
    said: heard === "" ? null : { text: heard, marks: [], waiting: true },
    talking: liveWords() !== "",
  });
};

/** Their resting sentences go to the transcript, and the words over the box with them. */
const keepResting = (): void => {
  window.clearTimeout(liveRest);
  liveRest = undefined;
  const resting = liveResting;
  liveResting = [];
  for (const sentence of resting) {
    update((progress) =>
      withSpoken(progress, { from: "person", text: sentence, at: Date.now() })
    );
  }
  if (resting.length > 0) {
    void noteLive();
  }
};

/** His line, as far as his summary goes: the summary itself, anew, or his answer to a change in it. */
const takeSummary = (heardText: string, final: boolean): void => {
  const was = state.summary;
  // His summary without `part("readback")` first: a long line that names itself a summary and
  // ends asking whether it is right. Without this it stood cut off, with no buttons (2026-11-29).
  if (
    !liveSumsUp &&
    final &&
    heardText.length >= unannouncedSummaryChars &&
    heardText.endsWith("?") &&
    leadsIn.test(heardText)
  ) {
    liveSumsUp = true;
  }
  // Agreed to: what he says after it (his goodbye) is no summary, however long.
  if (summaryAgreed) {
    return;
  }
  // After a change, only the summary said again takes its place: his short answer to the change
  // ("Sure, I'll add it: …") is no summary, however long (it replaced the summary, 2026-11-28).
  const restated =
    was === null || !summaryChanging
      ? heardText.length >= summaryChars
      : heardText.length >= Math.max(summaryChars, was.line.length * 0.7);
  if (liveSumsUp && restated) {
    // His summary: it stands big on the stage as he says it, in his place; anew after a change.
    // From now, reading it and answering it is no interview time: the clock stands still.
    if (was === null) {
      heldSince ??= Date.now();
    }
    summaryChanging = false;
    set({
      summary: {
        line: heardText,
        asked: false,
        round: (was?.round ?? 0) + 1,
        update: null,
      },
    });
  } else if (was !== null && summaryChanging && final) {
    // His answer to the change, without the summary again: under it, and they answer once more
    // (four of four simulated people were left without the buttons, 2026-11-28).
    summaryChanging = false;
    set({
      summary: {
        ...was,
        asked: false,
        round: was.round + 1,
        update: heardText,
      },
    });
  }
};

const liveSegment = ({ id, from, text, final }: LiveSegment): void => {
  const heardText = text.trim();
  if (from === "person") {
    if (final) {
      liveHeard.delete(id);
      if (heardText !== "") {
        // Said: it rests a moment where it stands, then becomes their line.
        liveResting.push(heardText);
        window.clearTimeout(liveRest);
        liveRest = window.setTimeout(() => {
          if (liveWords() === "") {
            keepResting();
            showHeard();
          } else {
            // They talk on: it goes with what they say next.
            liveRest = undefined;
          }
        }, restMs);
      }
    } else if (heardText === "") {
      liveHeard.delete(id);
    } else {
      liveHeard.set(id, heardText);
    }
    showHeard();
    return;
  }
  if (heardText === "") {
    return;
  }
  if (liveResting.length > 0) {
    // He answers what they said: it stands in the transcript before his answer, never after it.
    keepResting();
    showHeard();
  }
  if (hisStretch !== id) {
    hisStretch = id;
    sayingCount += 1;
    tone = null;
    set({ saying: sayingCount, from: 0 });
    // A new line: its words follow his voice from where it is now.
    hisVoiced = liveSpokeAt !== null;
    if (liveSpokeAt !== null) {
      liveSpokeAt = performance.now();
      paceFrom(0);
    }
  }
  asked = heardText.endsWith("?");
  hisWords = heardText;
  takeSummary(heardText, final);
  if (liveTextOnly || (hisVoiced && liveSpokeAt === null)) {
    // Without sound his line stands whole at once, to be read.
    set({ line: heardText, from: heardText.length });
  } else if (hisVoiced) {
    // While his voice goes on, his words keep following it: never the whole line at once, for a frame.
    set({ line: heardText, from: Math.min(state.from, heardText.length) });
  } else {
    // Told ahead of his voice: it comes on the stage as he starts to say it.
    hisUnseen = heardText;
    set({ ahead: heardText });
  }
  if (final) {
    hisStretch = null;
    hisWords = "";
    const apart = hisFirst;
    hisFirst = false;
    update((progress) =>
      withSpoken(
        progress,
        { from: "stephen", text: heardText, at: Date.now() },
        apart
      )
    );
    if (apart) {
      flushEarly();
    }
  }
};

/** What he does, as the session says it. */
const liveDoing = (doing: LiveDoing): void => {
  if (doing === "speaking") {
    // His line as they pressed "I'm ready" gives way the moment the conversation speaks.
    rest();
    if (liveResting.length > 0) {
      // His voice answers what they said: it goes to the transcript first.
      keepResting();
      showHeard();
    }
    show("speaking");
    paceLive(true);
    // His voice plays as the agent sends it: when they talk over him, the agent
    // stops him itself. Hushing him here on what the microphone heard cut his own voice off.
    live?.hush(false);
    return;
  }
  paceLive(false);
  live?.hush(false);
  if (liveResting.length > 0 && liveRest === undefined && liveWords() === "") {
    keepResting();
    showHeard();
  }
  if (doing === "thinking" || doing === "initializing") {
    show("thinking");
    return;
  }
  if (state.summary !== null && !state.summary.asked) {
    // His summary is said, and he asks whether it is right: they answer under it, with the
    // buttons, and nothing more is listened to until they want to change something.
    set({ summary: { ...state.summary, asked: true } });
    holdForSummary(true);
  }
  show("listening");
};

/** He goes to another part: the screen follows; at the end, his summary takes the stage. */
const livePart = (part: InterviewPhase): void => {
  if (part === "readback") {
    // He sums it up himself, in the conversation: what he says is the one summary, shown on
    // the stage as he says it, and their yes or change goes back to him (the owner's ask,
    // 2026-11-27). He says goodbye and hangs up once they agree (`finished`).
    liveSumsUp = true;
    // Kept: back on the link before it was agreed to, they find it summed up (page.tsx `atEnd`).
    update((progress) => steered(progress, { phase: part, wants: "answer" }));
    return;
  }
  update((progress) => steered(progress, { phase: part, wants: "answer" }));
};

/**
 * The session is left: what they said last is written down first, unless
 * `quick`, as when the page is left; then it is closed. What couldn't be
 * written down stays owed, with the pass and what was heard (`written`).
 */
const left = async (quick: boolean): Promise<void> => {
  const session = live;
  liveEar?.close();
  liveEar = null;
  // Nothing more of him is heard from now: what is still noted below takes a moment.
  session?.hush(true);
  void session?.setMuted(true);
  keepResting();
  liveCount += 1;
  live = null;
  liveMuting?.();
  liveMuting = null;
  paceLive(false);
  liveLevel?.();
  liveLevel = null;
  liveHeard.clear();
  // His line cut off: kept as far as it came, so he says it again when they come back.
  const cut = hisStretch === null ? "" : hisWords;
  if (session !== null && cut !== "") {
    update((progress) =>
      withSpoken(progress, { from: "stephen", text: cut, at: Date.now() })
    );
  }
  hisStretch = null;
  hisWords = "";
  hisVoiced = false;
  hisUnseen = null;
  summaryHeld = false;
  summaryChanging = false;
  summaryAgreed = false;
  set({ ahead: null, summary: null, joined: false });
  if (on) {
    // Left while on screen (it dropped, or another opens): not interview time until one is open.
    heldSince ??= Date.now();
  }
  liveSumsUp = false;
  // Told its minutes are over: the next conversation, after a drop, a pause or a switch of
  // language, sums it up at once too.
  if (toldTimeUp) {
    sumUpOnJoin = true;
  }
  if (session === null) {
    return;
  }
  const pass = livePass;
  if (quick) {
    notesBehind = false;
  } else {
    await noteLive();
  }
  // Not when another conversation was opened meanwhile: the pass is that one's then.
  if (livePass === pass && !notesBehind) {
    livePass = null;
    liveSaid = null;
  }
  await session.close();
};

/** The conversation ended as it wasn't the person the link is for; kept for this page only. */
let notThemNow = false;
const notThemListeners = new Set<() => void>();
const setNotThem = (value: boolean): void => {
  notThemNow = value;
  for (const listener of notThemListeners) {
    listener();
  }
};
const onNotThem = (listener: () => void): (() => void) => {
  notThemListeners.add(listener);
  return () => {
    notThemListeners.delete(listener);
  };
};
/** Whether Stephen ended the conversation as it wasn't the person the link is for. */
export const useNotThem = (): boolean =>
  useSyncExternalStore(
    onNotThem,
    () => notThemNow,
    () => false
  );

/** They stopped for now in the conversation (`stopFunction`): kept for this page, until they carry on. */
let stoppedNow = false;
const stoppedListeners = new Set<() => void>();
const setStoppedNow = (value: boolean): void => {
  stoppedNow = value;
  for (const listener of stoppedListeners) {
    listener();
  }
};
const onStopped = (listener: () => void): (() => void) => {
  stoppedListeners.add(listener);
  return () => {
    stoppedListeners.delete(listener);
  };
};
/** Whether they told Stephen they want to stop for now, said yes when he asked, and he let them go. */
export const useStoppedForNow = (): boolean =>
  useSyncExternalStore(
    onStopped,
    () => stoppedNow,
    () => false
  );
/**
 * Paused with something written down, they say they are done: what was said is written down, then
 * it is agreed as it stands, as when he hangs up after his summary. A way out when he said goodbye
 * but the page couldn't tell it was the end. False when it couldn't be written down yet.
 */
export const doneNow = async (): Promise<boolean> => {
  await leaving;
  // What was said, written down first.
  if (!(await written())) {
    return false;
  }
  toldTimeUp = false;
  sumUpOnJoin = false;
  update(approved);
  approveWhenKept();
  return true;
};

/**
 * Back on the link after he summed it up, before it was agreed to (it broke off at his goodbye):
 * it opens paused, with the way to say they are done, not as a live conversation.
 */
export const pausedAtEnd = (): void => {
  setStoppedNow(true);
};

/** They carry on after stopping for now: the conversation opens again where it was. */
export const carryOnAfterStop = (): void => {
  setStoppedNow(false);
};

/** Leaves the session (`left`), and has whoever opens the next one wait until it is left. */
const leaveLive = async ({ quick = false } = {}): Promise<void> => {
  leaving = left(quick);
  await leaving;
};

/** What they said couldn't be written down: said in the bar at the top, with `again` to try once more. */
const notWritten = (again: () => void): void => {
  show("idle", { sign: null });
  if (words !== null) {
    stuck(words.notNoted, again);
  }
};

/**
 * The agent summed up what they said, heard whether it is right and said
 * goodbye, then hung up: the session is left, what was said written down,
 * and it is agreed as it stands. No second summary is read back here.
 */
const toEnd = async (): Promise<void> => {
  const count = liveCount;
  show("thinking");
  await leaveLive();
  // oxlint-disable-next-line no-use-before-define -- the rest of it, also when tried again
  await endWritten(count + 1);
};

/** The end, once what was said is written down: nothing is agreed to that misses an answer. */
const endWritten = async (count: number): Promise<void> => {
  const done = await written();
  if (!on || liveCount !== count) {
    return;
  }
  if (!done) {
    notWritten(() => {
      show("thinking");
      void endWritten(count);
    });
    return;
  }
  rest();
  show("idle", { line: "", said: null, sign: null });
  // Agreed: back to add something later is a conversation of its own.
  toldTimeUp = false;
  sumUpOnJoin = false;
  update(approved);
  approveWhenKept();
};

/** How a new session opens: as the interview stands, or in the language they just switched to. */
const eventOf = (
  opening: ReturnType<typeof openingEvent>,
  locale: string
): "start" | "resume" | "add" | "language" => {
  const switched = sessionIn !== null && sessionIn !== locale;
  sessionIn = locale;
  if (opening === "start" || opening === "add") {
    return opening;
  }
  return switched ? "language" : "resume";
};

/** How often the session is told they are still talking, at most, in ms: the agent holds back a moment each time. */
const stillTalkingMs = 900;
let toldTalkingAt = 0;

/** Tells the session they are still talking, at most every `stillTalkingMs`. */
const stillTalking = (session: Live): void => {
  const now = performance.now();
  if (now - toldTalkingAt >= stillTalkingMs) {
    toldTalkingAt = now;
    session.typing();
  }
};

/**
 * Our own ear beside a session that only says their words once their turn
 * is over (the ElevenLabs agent): what it hears while they talk stands over
 * the box at once, until the session's words for that turn come. It only
 * shows: the session hears their answer.
 */
const overhearLive = async (session: Live, count: number): Promise<void> => {
  const { overheard } = session;
  const link = linkNow();
  if (words === null || link === null) {
    return;
  }
  const opened = await openEar({
    locale: words.locale,
    link,
    // While he speaks, only a voice that stays is theirs: his own, from the speaker, never.
    wary: () => state.doing === "speaking",
    // It only shows their words: the session hears their answer, so nothing is written down from a recording.
    recordings: false,
  });
  if (opened === null) {
    return;
  }
  if (!on || liveCount !== count || live !== session) {
    opened.close();
    return;
  }
  liveEar = opened;
  opened.on((event) => {
    if (liveEar !== opened || summaryHeld) {
      // Over his summary's buttons, what the room says is not theirs to show.
      return;
    }
    if (event.type === "words") {
      overheard(event.text, event.settled);
    }
    if (
      (event.type === "stretch-start" || event.type === "words") &&
      opened.talking &&
      state.doing !== "speaking"
    ) {
      // They are talking: he waits, rather than taking a breath of theirs for the end of their turn.
      stillTalking(session);
    }
  });
};

/** Whether asking core again can help: nothing came back, our side failed, or too much came at once. Not a budget spent, a link that doesn't work or an interview withdrawn. */
const worthAgain = ({ status, code }: Refused): boolean =>
  status === 0 || status >= 500 || code === "interview.limited";

/** No conversation could be had: why stands in the bar at the top, with a way to try again where that can help. */
/** What stops the page from opening the conversation again by itself; none while it isn't waiting to. */
let stopRejoining: (() => void) | null = null;

/**
 * The conversation dropped (a lost connection, mostly): it opens again by
 * itself, the moment the browser is back online, or a few seconds on while
 * it seems online, at most a few times; the bar's button does it at once.
 * What was said is kept all along, and he goes on where it was.
 */
const rejoinBySelf = (): void => {
  stopRejoining?.();
  let tries = 0;
  let timer: number | undefined;
  const again = (): void => {
    stopRejoining?.();
    if (on) {
      // oxlint-disable-next-line no-use-before-define -- opened once more
      void converse();
    }
  };
  const later = (): void => {
    if (tries >= 3) {
      return;
    }
    tries += 1;
    timer = window.setTimeout(
      () => {
        if (navigator.onLine) {
          again();
        } else {
          later();
        }
      },
      3000 * 2 ** (tries - 1)
    );
  };
  window.addEventListener("online", again);
  later();
  stopRejoining = () => {
    window.removeEventListener("online", again);
    window.clearTimeout(timer);
    stopRejoining = null;
  };
};

const notOpened = (message: string, again: boolean): void => {
  show("idle", { sign: null });
  stuck(
    message,
    again
      ? () => {
          stopRejoining?.();
          // oxlint-disable-next-line no-use-before-define -- opened once more
          void converse();
        }
      : null
  );
};

/** What a conversation's handlers do that is only defined further down: set there. */
const further = {
  typeFromNow: (): void => {
    // Set below, once the loop's start and stop are.
  },
};

/** What the conversation tells, while it is the one the page is in. */
const handlersFor = (count: number): Parameters<typeof joinLive>[1] => {
  const mine = (): boolean => liveCount === count && on;
  return {
    segment: (segment) => {
      if (mine()) {
        liveSegment(segment);
      }
    },
    doing: (doing) => {
      if (mine()) {
        liveDoing(doing);
      }
    },
    part: (part) => {
      if (mine()) {
        livePart(part);
      }
    },
    ended: () => {
      if (mine() && words !== null) {
        // It dropped: what was said is kept and written down, and they are told, with a way to go
        // on; it opens again by itself once the connection is back.
        void leaveLive();
        notOpened(navigator.onLine ? words.dropped : words.offline, true);
        rejoinBySelf();
      }
    },
    notThem: () => {
      if (mine()) {
        // Not the person the link is for: it ends here, said on a screen of its own (page.tsx).
        void leaveLive({ quick: true });
        // What whoever it was said here is taken out, and kept so: none of it is the person's.
        const from = sessionFrom;
        update((progress) => withoutStranger(progress, from));
        keepNow();
        rest();
        show("idle", { line: "", said: null, sign: null });
        setNotThem(true);
      }
    },
    typeInstead: () => {
      if (mine()) {
        further.typeFromNow();
      }
    },
    stopped: () => {
      if (mine()) {
        // They stop for now: what was said is kept, and the interview waits for them, paused (page.tsx).
        void leaveLive();
        rest();
        show("idle", { line: "", said: null, sign: null });
        setStoppedNow(true);
      }
    },
    finished: () => {
      if (mine()) {
        // He summed it up, they agreed and he said goodbye: what was said is written down, and that is the end.
        void toEnd();
      }
    },
    failed: () => {
      if (mine() && words !== null) {
        // It began, but his first line never came: no conversation. Spoken, it goes on typed;
        // typed, it is said as one that could not start.
        void leaveLive({ quick: true });
        if (liveTextOnly) {
          notOpened(words.notStarted, true);
        } else {
          // oxlint-disable-next-line no-use-before-define -- typed, opened anew
          fallBackToText();
        }
      }
    },
  };
};

/** The conversation is the page's now: muted as the box says, and overheard for their words as they talk. */
const joinedLive = (joined: Live, count: number): void => {
  live = joined;
  // Open: the clock goes on from here, what went before it isn't interview time.
  unheld();
  set({ joined: true });
  livePass = joined.pass;
  liveSaid = joined.said;
  liveNoted = 0;
  // What they typed while there was none goes to him now, as their turn.
  for (const text of unsent) {
    joined.type(text);
  }
  if (unsent.length > 0) {
    unsent = [];
    void noteLive();
  }
  if (joined.textOnly) {
    return;
  }
  if (micHeld()) {
    void muteQuietly(joined, true);
  }
  liveMuting = watchMute(() => {
    void muteQuietly(joined, micHeld());
  });
  void overhearLive(joined, count);
};

/**
 * Their voice conversation couldn't be had: it goes on typed, by itself, opened anew where it
 * stood, and the box says why (`fellBack`) until they choose to talk again.
 */
const fallBackToText = (): void => {
  update((progress) => ({ ...progress, mode: "type" }));
  setSound(false);
  set({ fellBack: true });
  // oxlint-disable-next-line no-use-before-define -- opened anew, typed
  void converse();
};

/** The next conversation is spoken, or typed (`textOnly`): what the page holds for it is readied. */
const readyToJoin = (textOnly: boolean): void => {
  liveTextOnly = textOnly;
  if (textOnly) {
    return;
  }
  if (state.fellBack) {
    // They chose to talk again: the box no longer says it went on typed.
    set({ fellBack: false });
  }
  // The level of their voice, for the hill in the box: the session holds a microphone of its own.
  liveLevel ??= watchLevel(() => {
    // Only the level: the session hears them.
  });
};

/** No conversation came of it: why, or, spoken, on typed by itself. */
const notJoined = (told: LoopWords, joined: Refused | null): void => {
  if (joined !== null) {
    // Why core opened none, as core said it: a budget spent for today, not set up, withdrawn, a link that doesn't work.
    notOpened(joined.message, worthAgain(joined));
    return;
  }
  // Spoken, the browser couldn't join it (no WebRTC, or it broke): it goes on typed.
  if (liveTextOnly) {
    notOpened(told.notStarted, true);
  } else {
    fallBackToText();
  }
};

/**
 * The conversation is opened, at the start or again where it stood: with
 * their voice, or without sound for whoever types or has no microphone
 * here. When none can be had the bar at the top says why; nothing goes on
 * in another way.
 */
const converse = async (): Promise<void> => {
  const told = words;
  if (told === null) {
    return;
  }
  show("thinking");
  // Until it is open, none of this is interview time (people lost 10 to 15 of their 20 minutes to
  // failures, 2026-11-28).
  heldSince ??= Date.now();
  const count = liveCount;
  // The one before is left first, and what was said in it written down: a new one's notes start at its own answers.
  await leaving;
  const done = await written();
  if (!on || liveCount !== count) {
    return;
  }
  if (!done) {
    notWritten(() => {
      void converse();
    });
    return;
  }
  if (progressNow().mode === "talk" && !(await reachMic())) {
    if (!on || liveCount !== count) {
      return;
    }
    // No microphone here: said in the bar at the top (composer.tsx), and they type to him instead.
    update((progress) => ({ ...progress, mode: "type" }));
    setSound(false);
  }
  const standing = standingOf(told);
  if (!on || liveCount !== count || standing === null) {
    return;
  }
  const now = progressNow();
  readyToJoin(now.mode !== "talk");
  const before = now.lines.filter(({ removed }) => removed !== true);
  sessionFrom = { lines: now.lines.length, facts: now.facts.length };
  hisFirst = true;
  const event = eventOf(openingEvent(now), standing.locale);
  // In another language than the last conversation, however the switch came (the page remounts
  // on a new language): he goes on in it at once.
  if (event === "language") {
    switching = "language";
  }
  const joined = await joinLive(
    {
      action: "open",
      event,
      ...standing,
      // What a new session doesn't know: the conversation before.
      before: before
        .map(({ from, text }) => ({ from, text }))
        .slice(-interviewLimits.lines),
    },
    handlersFor(count),
    liveTextOnly,
    // Back after a pause or a reload: no new hello, just whether they're ready to go on.
    openingFor(told, before.length > 0, minutesAt(now, Date.now()))
  );
  if (!on || liveCount !== count) {
    if (joined !== null && !isRefused(joined)) {
      await joined.close();
    }
    return;
  }
  if (joined === null || isRefused(joined)) {
    notJoined(told, joined);
    return;
  }
  unstuck();
  joinedLive(joined, count);
};

/**
 * The minutes are over (the owner's ask, 2026-11-28: one summary, never a second read-back of
 * its own): he is told so in the conversation, finishes his point and sums up as he always does
 * at the end, on the stage, and they answer it there. Said to him once.
 */
export const timeIsUp = (): void => {
  if (toldTimeUp || words === null) {
    return;
  }
  toldTimeUp = true;
  if (live === null) {
    sumUpOnJoin = true;
    return;
  }
  live.nudge(words.timeUpNote);
};

/** How loud he and they are in the session now, 0 to 1: nothing outside one. */
export const liveLevels = (): { his: number; theirs: number } =>
  live?.levels() ?? { his: 0, theirs: 0 };

/** They are typing: in a conversation, he waits for it. */
export const typingNow = (): void => {
  live?.typing();
};

/**
 * What they typed is their answer. In the conversation it goes to him
 * there, as their turn, with their voice or without sound. Typed while no conversation is open, it stands in the transcript and
 * goes to him once one is, which trying again opens.
 */
export const sendTyped = (text: string): void => {
  const typed = text.trim();
  if (typed === "") {
    return;
  }
  if (!on) {
    // Typed during the guide, before the conversation: kept, and his once he has said his first
    // line (30 simulated people lost such a message, 2026-11-28).
    early.push(typed);
    showEarly();
    return;
  }
  const at = performance.now();
  meter.sent(at);
  update((progress) =>
    withLine(progress, {
      from: "person",
      text: typed,
      typed: true,
      at: Date.now(),
    })
  );
  if (live === null) {
    unsent.push(typed);
    goOn();
    return;
  }
  live.type(typed);
  void noteLive();
};

/** They agree with the summary he gave: their yes goes to him, as said. */
export const agreeToSummary = (): void => {
  if (!on || words === null || state.summary === null) {
    return;
  }
  set({ sign: "check" });
  summaryAgreed = true;
  sendTyped(words.yes);
};

/** They want to change something in his summary: he listens again, and they say or type it. */
export const changeSummary = (): void => {
  summaryChanging = true;
  summaryAgreed = false;
  holdForSummary(false);
};

/** This tab, among the tabs with the same interview open (`claimTab`). */
const tabId = crypto.randomUUID();
let tabs: BroadcastChannel | null = null;

/**
 * The conversation goes on in this tab: any other tab with the same interview stops and says so,
 * with the way to take it back. In a stale tab what was sent vanished unsaid (2026-11-29).
 */
const claimTab = (): void => {
  const link = linkNow();
  if (link === null || typeof BroadcastChannel === "undefined") {
    return;
  }
  if (tabs === null) {
    tabs = new BroadcastChannel(`grasp-interview-${link.secret.slice(0, 12)}`);
    tabs.addEventListener("message", (event: MessageEvent<unknown>) => {
      const from =
        typeof event.data === "object" &&
        event.data !== null &&
        "tab" in event.data
          ? event.data.tab
          : null;
      if (from !== tabId && on) {
        // oxlint-disable-next-line no-use-before-define -- the two call each other
        elsewhereNow();
      }
    });
  }
  // oxlint-disable-next-line unicorn/require-post-message-target-origin -- a BroadcastChannel has no origin to name
  tabs.postMessage({ tab: tabId });
};

/** Another tab took the conversation: this one leaves it, and offers to take it back. */
const elsewhereNow = (): void => {
  void leaveLive();
  show("idle", { line: "", said: null, sign: null });
  if (words !== null) {
    stuck(words.elsewhere, () => {
      claimTab();
      void converse();
    });
  }
};

/** Stops watching whether the browser is online (`watchConnection`). */
let unwatchConnection: (() => void) | null = null;

/**
 * Offline, the bar at the top says so at once and the clock stands still (it ran on with nothing
 * on screen, 2026-11-28); back online, the bar goes, and a conversation that dropped meanwhile
 * opens again by itself (`rejoinBySelf`). What they type meanwhile is kept.
 */
const watchConnection = (): void => {
  unwatchConnection?.();
  const offline = (): void => {
    if (on && words !== null && state.trouble === null) {
      stuck(words.offline, null);
    }
  };
  const online = (): void => {
    if (on && words !== null && state.trouble?.message === words.offline) {
      unstuck();
    }
  };
  window.addEventListener("offline", offline);
  window.addEventListener("online", online);
  if (!navigator.onLine) {
    offline();
  }
  unwatchConnection = () => {
    window.removeEventListener("offline", offline);
    window.removeEventListener("online", online);
    unwatchConnection = null;
  };
};

/**
 * The conversation begins, or goes on where it was: with nothing said, his
 * first line; back on the link, where they were.
 */
export const startLoop = (): void => {
  if (on || words === null) {
    return;
  }
  on = true;
  watchConnection();
  claimTab();
  owed = null;
  state = idle;
  showEarly();
  unmeasure = onFirstSound((at) => {
    meter.voice(at);
  });
  const now = progressNow();
  // Whoever chose to type isn't surprised by a voice, back on the link too.
  if (now.mode === "type") {
    setSound(false);
  }
  if (isReading(now)) {
    // Kept from before there was one summary only, at the old read-back: back in the
    // conversation, where he sums it up at once.
    update((progress) =>
      steered(progress, { phase: progress.phase, wants: "answer" })
    );
    sumUpOnJoin = true;
  }
  void converse();
};

/**
 * The conversation is left, and what was said in it written down, unless
 * the copy kept elsewhere took this one's place: then nothing of this one
 * is owed any more either.
 */
export const stopLoop = ({ keep = true }: { keep?: boolean } = {}): void => {
  stopRejoining?.();
  unwatchConnection?.();
  on = false;
  void leaveLive({ quick: !keep });
  if (!keep) {
    unsent = [];
    early = [];
  }
  owed = null;
  unheld();
  // The microphone is let go of; a new conversation never starts muted.
  hangUp();
  muteMic(false);
  meter.stop();
  unmeasure?.();
  unmeasure = null;
  rest();
  state = idle;
  for (const listener of listeners) {
    listener();
  }
};

/**
 * What the conversation says by itself follows the language on screen.
 * Switched while it runs, he stops at once, mid-word if he must, and goes
 * on in the new language: a new conversation in it, heard and answered in
 * it. Nothing of the old language is said in the new one's voice, nor the
 * other way round.
 */
export const setLoopWords = (next: LoopWords): void => {
  const was = words;
  words = next;
  if (on && was !== null && was.locale !== next.locale) {
    stopLoop();
    startLoop();
  }
};

/**
 * They asked to type from now on (Stephen's `type_instead`): the conversation goes on typed, as
 * if they had chosen it, without sound, where it stood (Ruben, 2026-11-30).
 */
further.typeFromNow = (): void => {
  if (!on || progressNow().mode === "type") {
    return;
  }
  update((progress) => ({ ...progress, mode: "type" }));
  setSound(false);
  switching = "type";
  stopLoop();
  startLoop();
};
