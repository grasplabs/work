import {
  checkInMinutes,
  checkInNote,
} from "@grasp-os/shared/interview-check-in";
import type { CheckInPart } from "@grasp-os/shared/interview-check-in";
import { interviewLimits } from "@grasp-os/shared/interview-links";
import type {
  InterviewFact,
  InterviewProgress,
} from "@grasp-os/shared/interview-links";
import type { VoiceTag } from "@grasp-os/shared/interview-turn";
import type { VoiceLine } from "@grasp-os/shared/interview-voice";
import { useSyncExternalStore } from "react";

import { wait } from "../core.ts";
import { readingSeconds } from "../onboarding/setup.ts";
import { answerMeter } from "./answer-meter.ts";
import type { Measured } from "./answer-meter.ts";
import { inLab, interviewCall, isRefused } from "./api.ts";
import type { Refused } from "./api.ts";
import { secondsLeft } from "./countdown.tsx";
import type { DotSign } from "./dot-signs.ts";
import { openEar } from "./ear.ts";
import type { Ear } from "./ear.ts";
import {
  approveWhenKept,
  keepNow,
  kindNow,
  isHeld,
  onRefusedForGood,
  progressNow,
  update,
} from "./kept.ts";
import { forgetWarmLive, joinLive, warmLive } from "./live.ts";
import type { AgentOpening, Live, LiveDoing, LiveSegment } from "./live.ts";
import {
  hangUp,
  micMuted,
  micProblem,
  muteMic,
  reachMic,
  watchLevel,
  watchMute,
} from "./mic.ts";
import { checkedNotes, toldBack } from "./notes.ts";
import {
  afterTurn,
  approved,
  budgetMinutes,
  isReading,
  isTalking,
  minutesAt,
  openingEvent,
  steered,
  ticked,
  timeUpSecondsLeft,
  withLine,
  withPointChange,
  withSpoken,
  withoutStranger,
} from "./progress.ts";
import {
  primeRecording,
  recordingSaved,
  stopCapture,
} from "./research-audio.ts";
import {
  beginResearchMetrics,
  clearResearchMetrics,
  researchMetrics,
} from "./research-metrics.ts";
import { onFirstSound, setSound, stopSpeaking, unlockAudio } from "./speech.ts";
import { questionOf } from "./spoken.tsx";
import {
  availableChoices,
  preference,
  readChoices,
  withChoices,
  withoutPointChoices,
} from "./summary-picks.ts";
import type { SummaryPick, Choice } from "./summary-picks.ts";
import {
  isSensiblePoint,
  pointChange,
  pointsAfterNote,
  pointsOf,
} from "./summary-points.ts";
import type { PointChange, SummaryPoint } from "./summary-points.ts";
import { leadsIn, summaryChars } from "./summary-words.ts";
import type { LoopWords } from "./words.ts";

// The interview as it runs. It is one live conversation with Grasp's
// ElevenLabs agent (live.ts): ElevenLabs hears them and Stephen answers
// and speaks there, so he answers at once and they can talk over him.
// Their words show in the transcript as they are heard, and are kept
// as each stretch is settled. Whoever can't or won't talk
// types to the same agent, in a conversation without sound: his answers
// come as text, and stand on the stage to be read. The agent writes down
// what was said as it talks, through the page's `note` tool (live.ts):
// each fact is checked against their last answers as the page heard them
// (`notedLive`), and kept only when its words were said.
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
// it; when it drops, that it dropped. Each with a way to try again where
// that can help.
//
// Every answer typed is measured from when it was sent
// (answer-meter.ts), and told on `window` as a `loopEventName` event, so
// tests can follow the conversation.

/** What stands in the bar at the top when the conversation can't go on, and whether trying again can help (`goOn`). */
export interface LoopTrouble {
  message: string;
  again: boolean;
}

/** A point of the summary they took out: where it stood, and the facts that went with it as they were. */
interface RemovedPoint {
  at: number;
  pick: SummaryPick | undefined;
  point: SummaryPoint;
  facts: InterviewFact[];
}

/**
 * Keeps the point they are writing in, and closes it. What makes no sense is never kept: asked with
 * "stay" it stays open for them to put right, and this answers false; with "close" the card says
 * what it said before.
 */
type SettleEdit = (how: "stay" | "close") => boolean;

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
  /** Their pending reply in the transcript, until it is kept. */
  said: string | null;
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
    /**
     * Its points as they stand on the page, from when he has said it: what they change there
     * changes here and in the facts (`editSummaryPoint`), never in `line`, which is what he said.
     */
    points: SummaryPoint[] | null;
    /** In order of selection. A fresh read-back has its own point ids. */
    picks?: SummaryPick[] | undefined;
    // Keep the selected words through partial lines until the full read-back is ready.
    pending?: { text: string; choice: Choice }[] | undefined;
    /** The point they took out last, to put back. */
    removed: RemovedPoint | null;
    /** How the points stood before he last changed them himself: the page shows him doing it. */
    rewritten: { was: SummaryPoint[] } | null;
    asked: boolean;
    /** They pressed "Yes, that's right": the button shows busy while he wraps up. */
    agreed: boolean;
    /** They chose to change something: he listens and the box is there, until they put it away or he sums up anew. */
    changing: boolean;
    /** Which saying of it this is: one more each time he sums up again or answers a change. */
    round: number;
    /**
     * His answer to a change they asked for, when he gave it without the whole summary again
     * ("I added it: … Is it right now?"): shown in his cloud while the summary stands.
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

/**
 * The interview with its clock moved on (`ticked`), as a turn lands in the conversation or one
 * opens: they are there, so only a gap of more than `awayAfterMs` between turns is time away. To
 * now while the conversation goes on; while it is held, only to when it was held, as the time
 * held is added once it can go on (`unheld`), never again as a gap. Moved only as a conversation
 * opened, five minutes into one that never paused every further second was time away, so the
 * minutes stood still and the time was never up; counted both ways, an outage rewound them.
 */
export const clocked = (progress: InterviewProgress): InterviewProgress => {
  const at = heldSince ?? Date.now();
  return (progress.seenAt ?? 0) >= at ? progress : ticked(progress, at);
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
  primeRecording();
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

/**
 * A research interview is spoken only: no typed conversation is ever opened, not when the
 * microphone is refused, the voice connection fails or they ask to type. The bar says why it
 * can't go on, with a way to try again.
 */
let voiceOnly = false;
export const setVoiceOnly = (only: boolean): void => {
  voiceOnly = only;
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
 * What his check-ins (`checkInAfterTurn`) go by, held by this page only, until the interview is
 * agreed to or the loop stops for good (`forgetCheckIns`):
 *
 * - `mark`: the last minute mark he was told one at, and `last`: whether he had the one as he
 *   left for his last part. Each once.
 * - `areas`: the area of their work each fact belongs to, by its ID, as he named it with the fact
 *   (the `note` tool's `area`). Never kept with the interview, which the release before reads
 *   strictly (shared test/interview-rollback.test.ts); back after a reload, a check-in counts the
 *   pieces of work that come back instead.
 * - `part`: the part he said he went to last, his pass over the other areas (`others`) included,
 *   which the kept interview doesn't hold for the same reason.
 * - `unnoted`: their answers with something in them (`saysSomething`) since he last wrote a fact
 *   down, across the conversations of this page, a resumed one included: a check-in says so
 *   plainly once there are a few.
 */
const checkIns: {
  mark: number;
  last: boolean;
  areas: Map<string, string>;
  part: CheckInPart | null;
  unnoted: number;
} = { mark: 0, last: false, areas: new Map(), part: null, unnoted: 0 };
const forgetCheckIns = (): void => {
  checkIns.mark = 0;
  checkIns.last = false;
  checkIns.areas.clear();
  checkIns.part = null;
  checkIns.unnoted = 0;
};

/** The fewest words an answer has for there to be something in it to write down: never a "yes" or "I see". */
const answerWords = 5;

/** Whether an answer of theirs has something in it to write down. */
const saysSomething = (answer: string): boolean =>
  answer.split(/\s+/u).filter((word) => word !== "").length >= answerWords;

/** An answer of theirs landed: one more he wrote nothing down for yet, when it says something. */
const answeredUnnoted = (answer: string): void => {
  if (saysSomething(answer)) {
    checkIns.unnoted += 1;
  }
};

/**
 * How a conversation opens: his first line, in the language on screen
 * (the agent's `{{opening}}`, its one dynamic variable), and what it is
 * told after core's context: where the interview stands, as what is known,
 * never as an instruction. How long it ran before and, coming back, why it
 * opens again and the question that was open. Without a name, new, the
 * agent's own first line stands.
 */
const openingFor = (
  told: LoopWords,
  back: boolean,
  minutes: number
): AgentOpening & { summing: boolean } => {
  const ran = told.minutesNote(Math.floor(minutes));
  const switched = switching;
  switching = null;
  if (!back) {
    return {
      line: told.opening(firstName, leads),
      note: ran,
      summing: false,
    };
  }
  if (switched === "language") {
    // The question that was open is in the language before: he says he goes on in the new one.
    return {
      line: told.languageSwitched,
      note: [ran, told.languageNote].join("\n"),
      summing: false,
    };
  }
  // Back to one whose minutes were over: it is at its summary, and asks nothing again. Told so
  // only once it opened (`converse`): a try that fails tells it again on the next.
  const summing = switched !== "type" && sumUpOnJoin;
  const open = summing ? null : openQuestion();
  const why = switched === "type" ? told.typedNote : told.backNote;
  if (open !== null) {
    // The question that was open, asked again as his first line: answered straight away, nothing lost.
    return {
      line: switched === "type" ? open : told.welcomeBackTo(open),
      note: [ran, why, told.openQuestionNote(open), told.askedAgainNote].join(
        "\n"
      ),
      summing,
    };
  }
  return {
    line: told.welcomeBack,
    note: [ran, why, ...(summing ? [told.timeUpNote] : [])].join("\n"),
    summing,
  };
};

/** Where the interview stands, as core is told it with each call. */
/** Where the interview stands for a conversation opened now, as core is told it. */
const standingAt = (told: LoopWords) => {
  const at = heldSince ?? Date.now();
  const now = progressNow();
  return {
    locale: told.locale,
    facts: now.facts
      .filter(({ out }) => out !== true)
      .map(({ id, tag, text }) => ({ id, tag, text })),
    phase: now.phase,
    minutes: minutesAt(now, at),
    adding: now.adding,
  };
};

const standingOf = (told: LoopWords) => {
  if (!isHeld()) {
    return null;
  }
  // The clock moves on to this call first: the minutes core is told leave
  // out what was time away since the last one.
  update(clocked);
  return standingAt(told);
};

/** What a new conversation doesn't know: the conversation before, as core is sent it. */
const beforeOf = (lines: InterviewProgress["lines"]) =>
  lines
    .filter(({ removed }) => removed !== true)
    .map(({ from, text }) => ({ from, text }))
    .slice(-interviewLimits.lines);

/**
 * The first conversation, spoken, asked of core ahead as they press "I'm
 * ready" (guide.tsx, live.ts `warmLive`): opened while he says his line to
 * it, so it is there as he ends; never before the press, as core holds a
 * conversation's minutes from the moment it is asked. Only one that starts
 * the interview: a guide comes before anything was said.
 */
export const warmConversation = (): void => {
  const told = words;
  const now = progressNow();
  if (
    told === null ||
    !isHeld() ||
    now.mode !== "talk" ||
    openingEvent(now) !== "start"
  ) {
    return;
  }
  warmLive(
    {
      event: "start",
      ...standingAt(told),
      before: beforeOf(now.lines),
    },
    false
  );
};

/** The opening asked ahead is let go of: the guide was left before it went through. */
export const forgetWarmConversation = (): void => {
  forgetWarmLive();
};

/** The live conversation they are in, while there is one (live.ts). */
let live: Live | null = null;
/** The one being opened or held is without sound: they type, and his answers come as text. */
let liveTextOnly = false;
/** The conversation being left, until it is closed. */
let leaving: Promise<void> = Promise.resolve();
/** What they typed while no conversation was open: said to him once one is. */
let unsent: string[] = [];
/** Our own ear beside the session, for their words as they talk (`overhearLive`). */
let liveEar: Ear | null = null;
/** Their stretches still being heard, by ID: the live words in the transcript. */
const liveHeard = new Map<string, string>();
/** What they typed before the conversation began (in the guide): said to him after his first line. */
let early: string[] = [];

/** What they typed in the guide stands in the transcript until it goes to him (it vanished, 2026-11-28). */
const showEarly = (): void => {
  if (early.length > 0) {
    set({ said: early.join("\n") });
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
    })
  );
  // Told to him as what they typed before his question, never as its answer: "ok ready" was taken
  // for their job (a simulated run, 2026-11-29).
  session.nudge(
    `Before the first question, while the guide played, they typed: "${typed.slice(0, 500)}". It is not an answer to a question.`
  );
};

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

let liveMuting: (() => void) | null = null;
/** Keeps the level of their voice for the hill in the box, while in a session. */
let liveLevel: (() => void) | null = null;
/** Their sentences just said: kept together once the turn settles. */
let liveResting: string[] = [];
let liveRest: number | undefined;
/** Bumped as a session is joined or left: what comes of an older one counts for nothing. */
let liveCount = 0;

/** How long a sentence of theirs waits before it is kept, in ms. */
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
 * microphone and our own ear rest, also while they type what to change, so
 * talk around them never reaches him or the transcript.
 */
let summaryHeld = false;
/** They asked to change something in his summary: what he says next answers it. */
let summaryChanging = false;
/** Keeps the point they are still writing in, if they are (`onSettleEdit`). */
let settleEdit: SettleEdit | null = null;
/** They agreed to his summary: nothing he says after it takes its place. */
let summaryAgreed = false;
/** He finished his goodbye line after they agreed to his summary. */
let summaryGoodbyeSaid = false;
/** Fallback timer so agreeing to the summary always reaches the end screen even if he never hangs up. */
let summaryEndTimer: number | undefined;
/** Whether `toEnd` is already closing the session and approving the interview. */
let endingInterview = false;

/** If he never answers their "Yes, that's right" at all, finish anyway. */
const summaryNoReplyMs = 4000;
/** After he finishes his goodbye line, give his hang-up a brief beat before finishing anyway. */
const summaryAfterGoodbyeMs = 800;
/** Even if his goodbye voice stalls, never hold them on the summary screen past this. */
const summaryGoodbyeCapMs = 15_000;

/**
 * How long his summary waits for the voice to say it, told while he isn't speaking: either his
 * voice is still to begin, or it was over before the words came, and nothing more follows.
 */
const summaryVoiceMs = 1200;
/** Runs while a summary told without his voice waits for it (`summaryVoiceMs`). */
let summaryVoiceTimer: number | undefined;

const clearSummaryEndTimer = (): void => {
  window.clearTimeout(summaryEndTimer);
  summaryEndTimer = undefined;
};

const endSummaryAfter = (ms: number): void => {
  clearSummaryEndTimer();
  summaryEndTimer = window.setTimeout(() => {
    summaryEndTimer = undefined;
    if (on && summaryAgreed) {
      // oxlint-disable-next-line no-use-before-define -- ends the interview once agreed
      void toEnd();
    }
  }, ms);
};

/** Their microphone in the session: muted while they mute it, or while his summary waits for its answer. */
const micHeld = (): boolean => micMuted() || summaryHeld;

const followMicrophone = (): void => {
  if (micHeld()) {
    researchMetrics()?.pause();
  } else if (liveEar !== null) {
    researchMetrics()?.listen(state.doing === "speaking");
  }
};

/** The summary's answer is waited for, or no longer: the microphone follows. */
const holdForSummary = (held: boolean): void => {
  summaryHeld = held;
  followMicrophone();
  if (live !== null) {
    void muteQuietly(live, micHeld());
  }
};

/**
 * His summary is said, and he asks whether it is right: they answer under it, with the buttons,
 * and nothing more is listened to, but for a change in a research interview. From here its cards are
 * theirs: what he says unasked is no summary, until he goes to sum up again (`livePart`).
 */
const summaryAsked = (): void => {
  window.clearTimeout(summaryVoiceTimer);
  const { summary } = state;
  if (summary === null || summary.asked) {
    return;
  }
  liveSumsUp = false;
  const points = summary.points ?? pointsOf(summary.line, summary.round);
  const picks =
    summary.pending?.flatMap(({ text, choice }) => {
      const match = points.find((point) => point.text === text);
      return match ? [{ id: match.id, choice }] : [];
    }) ??
    summary.picks ??
    readChoices(progressNow().facts, points);
  set({
    summary: {
      ...summary,
      asked: true,
      points,
      pending: undefined,
      picks: voiceOnly ? undefined : picks,
    },
  });
  holdForSummary(!summary.changing || !voiceOnly);
};

/** His voice never came to the summary he was told to say, so it was over before: the line stands, and they are asked. */
const summaryUnvoiced = (): void => {
  if (hisUnseen !== null) {
    set({ line: hisUnseen, from: hisUnseen.length, ahead: null });
    hisUnseen = null;
  }
  summaryAsked();
};

/** What the agent is told when a note comes from a conversation the page is no longer in. */
const notNoted = "Nothing written down: this conversation is over.";

/** How many of the lines before this conversation its notes are checked against too (`saidBefore`). */
const linesBeforeChecked = 6;

/**
 * The last lines kept before this conversation opened: a rejoin, a
 * language switch, typing instead or the next day's resume start a new
 * one that heard nothing yet, and a fact from their last answer before it
 * was left out as not said.
 */
const saidBefore = (lines: number): VoiceLine[] =>
  progressNow()
    .lines.slice(0, lines)
    .filter(({ removed }) => removed !== true)
    .slice(-linesBeforeChecked)
    .map(({ from, text, typed }) =>
      typed === true ? { from, text, typed } : { from, text }
    );

/** The facts his summary is of: those still in, beyond what they picked on its cards. */
const factsNow = (): InterviewFact[] =>
  progressNow().facts.filter((fact) => !fact.out && !preference(fact));

/**
 * He changed what he wrote down from `was`, and the cards of the summary that stands say so at
 * once: what they agree to is what is kept. Something new stands there only as they tell him what
 * to change.
 */
const cardsFollow = (was: readonly InterviewFact[]): void => {
  const { summary } = state;
  if (summary === null) {
    return;
  }
  // The facts moved on from how they stood as a point was taken out: Undo would bring those back.
  const standing = { ...summary, removed: null };
  if (summary.points === null || summary.agreed) {
    set({ summary: standing });
    return;
  }
  const points = pointsAfterNote(
    summary.points,
    was,
    factsNow(),
    summaryChanging
  );
  const same = new Set(points.map(({ id, text }) => `${id} ${text}`));
  const moved =
    points.length !== summary.points.length ||
    summary.points.some(({ id, text }) => !same.has(`${id} ${text}`));
  // A pick goes with what its card stood for, also when the card itself stays for want of another.
  const gone = new Set(points.flatMap((each) => (each.gone ? each.id : [])));
  for (const point of summary.points) {
    if (gone.has(point.id) || !same.has(`${point.id} ${point.text}`)) {
      update((progress) => withoutPointChoices(progress, point));
    }
  }
  set({
    summary: {
      ...standing,
      points,
      rewritten: moved ? { was: summary.points } : summary.rewritten,
      picks: summary.picks?.filter(
        ({ id }) => !gone.has(id) && points.some((point) => point.id === id)
      ),
    },
  });
};

/**
 * What the agent wrote down with its `note` tool, kept as far as it holds
 * (notes.ts `checkedNotes`): checked against this conversation as the
 * page heard it. Answers what the agent is told back.
 */
const notedLive = (noted: unknown, said: readonly VoiceLine[]): string => {
  const before = progressNow();
  const factsBefore = factsNow();
  const { turn, left: leftOut } = checkedNotes(
    noted,
    said,
    before.facts.filter(({ out }) => out !== true).map(({ id }) => id),
    before.phase
  );
  update((progress) =>
    afterTurn(
      progress,
      { ...turn, wants: progress.wants },
      { answered: lastAnswer(), kind: kindNow() }
    )
  );
  const had = new Set(before.facts.map(({ id }) => id));
  const added = progressNow().facts.filter(({ id }) => !had.has(id));
  for (const fact of added) {
    const area = turn.facts.find(({ text }) => text === fact.text)?.area;
    if (area !== undefined) {
      checkIns.areas.set(fact.id, area);
    }
  }
  if (added.length + turn.changes.length > 0) {
    cardsFollow(factsBefore);
  }
  if (added.length > 0) {
    checkIns.unnoted = 0;
    if (on) {
      wroteDown();
    }
  }
  return toldBack(added, turn.changes.length, leftOut);
};
/** Their pending words: every stretch of theirs still being heard. */
const liveWords = (): string => [...liveHeard.values()].join(" ").trim();

/** Their live reply: their sentences resting there, then what is still being heard. */
const showHeard = (): void => {
  const heard = [...liveResting, liveWords()]
    .filter((part) => part !== "")
    .join(" ");
  set({
    said: heard === "" ? null : heard,
    talking: liveWords() !== "",
  });
};

/** The interview with its clock moved on to now, and the minutes it has taken (`clocked`). */
const usedNow = (): { now: InterviewProgress; minutes: number } => {
  const now = clocked(progressNow());
  return { now, minutes: minutesAt(now, heldSince ?? Date.now()) };
};

/**
 * Whether a check-in may be told now: in a conversation that is open and before its end, its
 * minutes not over, he isn't summing up (as this conversation knows, or as the interview kept
 * says, back after a drop, a pause or a reload in his summary), and it isn't one they came back
 * to to add something.
 */
const mayCheckIn = (): boolean => {
  const now = progressNow();
  return (
    live !== null &&
    !toldTimeUp &&
    !liveSumsUp &&
    state.summary === null &&
    now.phase !== "readback" &&
    !now.adding &&
    secondsLeft(now, heldSince ?? Date.now()) > timeUpSecondsLeft
  );
};

/**
 * Tells him where the interview stands against his checklist, in the conversation, as context: the
 * minutes used, the areas of their work written down so far and what is still open from the part
 * he is in (@grasp-os/shared/interview-check-in). A few lines in the conversation already open, no
 * request of its own: he finished one area up close and forgot the others they named (the owner's
 * test, 2026-12-05).
 */
const tellCheckIn = (): void => {
  const { now, minutes } = usedNow();
  live?.nudge(
    checkInNote({
      kind: kindNow(),
      facts: now.facts
        .filter(({ out }) => out !== true)
        .map(({ id, tag }) => {
          const area = checkIns.areas.get(id);
          return area === undefined ? { tag } : { tag, area };
        }),
      phase: checkIns.part === "others" ? "others" : now.phase,
      minutes,
      budget: budgetMinutes,
      unnoted: checkIns.unnoted,
    })
  );
};

/**
 * A turn landed, theirs or his: once the minutes used passed a mark (`checkInMinutes`) he wasn't
 * told at yet, a check-in. At a turn, not on a clock of its own: it is when he chooses what to ask
 * next, and a turn is what moves the interview's clock (`clocked`). A mark passed while no
 * conversation was open, or at its end, is let go.
 */
const checkInAfterTurn = (): void => {
  const used = usedNow().minutes;
  const mark =
    checkInMinutes(budgetMinutes).findLast((minutes) => used >= minutes) ?? 0;
  if (mark <= checkIns.mark || !mayCheckIn()) {
    return;
  }
  checkIns.mark = mark;
  tellCheckIn();
};

/** Keep each settled sentence before Stephen answers. */
const keepResting = (): void => {
  window.clearTimeout(liveRest);
  liveRest = undefined;
  const resting = liveResting;
  liveResting = [];
  for (const sentence of resting) {
    update((progress) =>
      withSpoken(clocked(progress), { from: "person", text: sentence })
    );
  }
  if (resting.length > 0) {
    checkInAfterTurn();
  }
};

/**
 * What he says over a summary that stands, asked for nothing: only the summary itself again, which
 * asks whether it is right, takes its place. Never a goodbye to someone quietly reading it.
 */
const isAside = (was: LoopState["summary"], heardText: string): boolean =>
  was !== null &&
  was.points !== null &&
  !summaryChanging &&
  !heardText.endsWith("?");

/**
 * Whether a line of his is the summary: long enough for one, and once one stands, long enough to be
 * it again. His short answer to a change ("Sure, I'll add it: …") is no summary, however long (it
 * replaced the summary, 2026-11-28), and asked for nothing, only a line that says a summary follows
 * takes its place, or the same line as more of it comes.
 */
const isSummary = (was: LoopState["summary"], heardText: string): boolean =>
  was === null
    ? heardText.length >= summaryChars
    : heardText.length >= Math.max(summaryChars, was.line.length * 0.7) &&
      (summaryChanging ||
        leadsIn.test(heardText) ||
        heardText.startsWith(was.line));

/**
 * His summary, as he says it: it stands big on the stage, in his place; anew after a change. They
 * are asked once his voice is over (`summaryAsked`).
 */
const standSummary = (
  was: LoopState["summary"],
  heardText: string,
  final: boolean
): void => {
  // From now, reading it and answering it is no interview time: the clock stands still.
  if (was === null) {
    heldSince ??= Date.now();
  }
  // What they were still writing in a point is kept, as he puts his points anew.
  settleEdit?.("close");
  summaryChanging = false;
  // Till they are asked, what more comes of it is it still.
  liveSumsUp = true;
  set({
    summary: {
      line: heardText,
      pending:
        state.summary?.pending ??
        state.summary?.picks?.flatMap(({ id, choice }) => {
          const point = state.summary?.points?.find((each) => each.id === id);
          return point ? [{ text: point.text, choice }] : [];
        }),
      points: null,
      removed: null,
      rewritten: null,
      asked: false,
      agreed: false,
      changing: false,
      round: (was?.round ?? 0) + 1,
      update: null,
    },
  });
  window.clearTimeout(summaryVoiceTimer);
  if (final && state.doing !== "speaking") {
    // Told once his voice was over, nothing more says he is done: they were left without the
    // buttons for good.
    summaryVoiceTimer = window.setTimeout(summaryUnvoiced, summaryVoiceMs);
  }
};

/** His line, as far as his summary goes: the summary itself, anew, or his answer to a change in it. */
const takeSummary = (heardText: string, final: boolean): void => {
  const was = state.summary;
  // His summary without `part("readback")` first: a long line that names itself a summary and
  // ends asking whether it is right. Without this it stood cut off, with no buttons (2026-11-29).
  if (
    was === null &&
    !liveSumsUp &&
    final &&
    heardText.length >= unannouncedSummaryChars &&
    heardText.endsWith("?") &&
    leadsIn.test(heardText)
  ) {
    liveSumsUp = true;
  }
  // Agreed to: what he says after it (his goodbye) is no summary, however long.
  if (summaryAgreed || isAside(was, heardText)) {
    return;
  }
  if ((liveSumsUp || summaryChanging) && isSummary(was, heardText)) {
    standSummary(was, heardText, final);
  } else if (was !== null && summaryChanging && final && !hisFirst) {
    // His answer to the change, without the summary again: under it, and they answer once more
    // (four of four simulated people were left without the buttons, 2026-11-28). While the box is
    // there he goes on listening: his "Sure, what would you like to change?" put it away and muted
    // them before they could say it (Ruben, 2026-12-18). His first line back is only a welcome.
    summaryChanging = was.changing;
    set({
      summary: {
        ...was,
        // Only while he is still saying it: told after, nothing would bring the buttons back.
        asked: was.asked && state.doing !== "speaking",
        agreed: false,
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
      answeredUnnoted(heardText);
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
    if (summaryAgreed) {
      summaryGoodbyeSaid = true;
    }
    const apart = hisFirst;
    hisFirst = false;
    update((progress) =>
      withSpoken(clocked(progress), { from: "stephen", text: heardText }, apart)
    );
    if (apart) {
      flushEarly();
    }
    // Spoken, their turn rests a moment before it is kept: his own line is a turn too, so a
    // check-in isn't an exchange late.
    checkInAfterTurn();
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
    // His voice is there to say the summary: they are asked once it is over.
    window.clearTimeout(summaryVoiceTimer);
    if (summaryAgreed) {
      // He is saying his goodbye: give him room to finish it, with an upper cap.
      endSummaryAfter(summaryGoodbyeCapMs);
    }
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
  if (summaryAgreed && summaryGoodbyeSaid) {
    // He finished his goodbye after they agreed: give his own hang-up a brief beat, then finish.
    endSummaryAfter(summaryAfterGoodbyeMs);
  } else {
    summaryAsked();
  }
  show("listening");
};

/** He goes to another part: the screen follows; at the end, his summary takes the stage. */
const livePart = (part: CheckInPart): void => {
  if (part === "you" && !checkIns.last && mayCheckIn()) {
    // His last part before the summary: what is still open of the part he leaves, so it is asked
    // now and not after it.
    checkIns.last = true;
    tellCheckIn();
  }
  checkIns.part = part;
  if (part === "others") {
    // His and the page's only: the kept interview stays at the part before it.
    return;
  }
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
 * The session is left, and closed. `keepSummary` when it went by itself: a summary he has said
 * stands without him, to read, put right and agree to; changing something opens the next one.
 */
const left = async (keepSummary: boolean): Promise<void> => {
  researchMetrics()?.pause();
  const session = live;
  liveEar?.close();
  liveEar = null;
  // Nothing more of him is heard from now: what is still noted below takes a moment.
  session?.hush(true);
  void session?.setMuted(true);
  // No longer the one open before what rests is kept: a check-in its turn is due waits for the
  // next conversation, never sent to this one as it closes.
  live = null;
  keepResting();
  liveCount += 1;
  if (!session) {
    // Capture can begin before joinLive returns the session. Release it before the microphone.
    stopCapture();
  }
  liveMuting?.();
  liveMuting = null;
  paceLive(false);
  liveLevel?.();
  liveLevel = null;
  liveHeard.clear();
  showHeard();
  // His line cut off: kept as far as it came, so he says it again when they come back.
  const cut = hisStretch === null ? "" : hisWords;
  if (session !== null && cut !== "") {
    update((progress) => withSpoken(progress, { from: "stephen", text: cut }));
  }
  hisStretch = null;
  hisWords = "";
  hisVoiced = false;
  hisUnseen = null;
  clearSummaryEndTimer();
  window.clearTimeout(summaryVoiceTimer);
  summaryAgreed = false;
  summaryGoodbyeSaid = false;
  const standing =
    keepSummary && state.summary !== null && state.summary.points !== null
      ? { ...state.summary, asked: true }
      : null;
  set({ ahead: null, summary: standing, joined: false });
  if (on) {
    // Left while on screen (it dropped, or another opens): not interview time until one is open.
    heldSince ??= Date.now();
  }
  if (standing === null) {
    summaryHeld = false;
    summaryChanging = false;
    liveSumsUp = false;
  }
  // Told its minutes are over: the next conversation, after a drop, a pause or a switch of
  // language, sums it up at once too.
  if (toldTimeUp) {
    sumUpOnJoin = true;
  }
  await session?.close();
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
const saveChoices = (
  progress: InterviewProgress,
  summary: LoopState["summary"]
) =>
  !voiceOnly && words && summary?.points && summary.picks
    ? withChoices(progress, summary.points, summary.picks, words.choices)
    : progress;

// Paused can approve only what survives leaving the conversation.
export const saveSummaryBeforePause = (): void => {
  settleEdit?.("close");
  update((progress) => saveChoices(progress, state.summary));
};

/**
 * Paused with something written down, they say they are done: it is agreed as it stands, as when
 * he hangs up after his summary. A way out when he said goodbye but the page couldn't tell it was
 * the end.
 */
export const doneNow = async (): Promise<void> => {
  await leaving;
  // A recording the interview needs is saved before it counts as done; a failed one holds the page.
  if (!(await recordingSaved())) {
    return;
  }
  toldTimeUp = false;
  sumUpOnJoin = false;
  forgetCheckIns();
  settleEdit?.("close");
  update((progress) => approved(saveChoices(progress, state.summary)));
  approveWhenKept();
  setStoppedNow(false);
};

/**
 * Back on the link after he summed it up, before it was agreed to (it broke off at his goodbye):
 * it opens paused, with the way to say they are done, not as a live conversation.
 */
export const pausedAtEnd = (): void => {
  setStoppedNow(true);
};

// A visit can span many connections. If the speaker is wrong, discard
// the whole visit, including what was saved before a drop or a switch.
let visitStart: InterviewProgress | null = null;

/** Continuing after a pause or adding to approved answers starts a new visit. */
export const startVisit = (): void => {
  visitStart = progressNow();
  setStoppedNow(false);
};

/** Leaves the session (`left`), and has whoever opens the next one wait until it is left. */
const leaveLive = async (keepSummary = false): Promise<void> => {
  leaving = left(keepSummary);
  await leaving;
};

/**
 * The session went while his summary stood there to be read: nothing is said about it, as they
 * need nothing of him until they want to change something. Reading it over, or putting a point
 * right, took longer than the agent waits, and the cards went from under them.
 */
const leftReading = (): boolean => {
  const { summary } = state;
  if (summary === null || summary.points === null || summary.changing) {
    return false;
  }
  void leaveLive(true);
  rest();
  show("idle", { sign: null });
  return true;
};

/**
 * The agent summed up what they said, heard whether it is right and said
 * goodbye, then hung up: the session is left, and it is agreed as it
 * stands. No second summary is read back here.
 */
const toEnd = async (): Promise<void> => {
  if (endingInterview) {
    return;
  }
  endingInterview = true;
  clearSummaryEndTimer();
  try {
    settleEdit?.("close");
    const { summary } = state;
    const count = liveCount;
    show("thinking");
    await leaveLive();
    if (!on || liveCount !== count + 1) {
      return;
    }
    // A recording the interview needs is saved before it is agreed: its last clips are still on
    // their way. One that failed holds the page (research.tsx), and the interview stays open.
    const saved = await recordingSaved();
    if (!on || liveCount !== count + 1) {
      return;
    }
    rest();
    show("idle", { line: "", said: null, sign: null });
    if (!saved) {
      return;
    }
    // Agreed: back to add something later is a conversation of its own.
    toldTimeUp = false;
    sumUpOnJoin = false;
    forgetCheckIns();
    update((progress) => approved(saveChoices(progress, summary)));
    approveWhenKept();
  } finally {
    endingInterview = false;
  }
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
  const interview = interviewCall();
  if (words === null || interview === null) {
    return;
  }
  const opened = await openEar({
    locale: words.locale,
    interview,
    // While he speaks, only a voice that stays is theirs: his own, from the speaker, never.
    wary: () => state.doing === "speaking",
    // It only shows their words: the session hears their answer, so nothing is written down from a recording.
    recordings: false,
  });
  if (opened === null) {
    if (on && liveCount === count && live === session) {
      researchMetrics()?.failure("microphoneFailures");
    }
    return;
  }
  if (!on || liveCount !== count || live !== session) {
    opened.close();
    return;
  }
  liveEar = opened;
  followMicrophone();
  opened.on((event) => {
    if (liveEar !== opened || summaryHeld) {
      // Over his summary's buttons, what the room says is not theirs to show.
      return;
    }
    if (event.type === "stretch-start" || event.type === "stretch-end") {
      researchMetrics()?.participant(event.type === "stretch-start");
    }
    if (event.type === "words") {
      overheard(event.text, event.settled);
    }
    if (
      (event.type === "stretch-start" ||
        event.type === "speaking" ||
        event.type === "words") &&
      opened.talking &&
      state.doing !== "speaking"
    ) {
      // They are talking: he waits, rather than taking a breath of theirs for the end of their turn.
      stillTalking(session);
    }
  });
};

/** Whether asking core again can help: nothing came back, our side failed (or is busy, or still closing the conversation before), too much came at once, or the interview is open in another window, which they can close. Not a budget spent, an interview that isn't theirs or one withdrawn. */
const worthAgain = ({ why, code }: Refused): boolean =>
  why !== "refused" || code === "interview.voice_elsewhere";

/** How often, and how far apart, a refusal that settles by itself is asked again before it is shown (`settlingSoon`). */
const quietTries = 4;
const quietTryMs = 2500;

/** A refusal that usually passes within seconds: the conversation before still counted as open, or closing, or every slot taken. */
const settlingSoon = ({ code }: Refused): boolean =>
  code === "interview.voice_elsewhere" ||
  code === "interview.voice_closing" ||
  code === "interview.voice_busy";

/**
 * Joins, and asks again quietly a refusal that settles by itself
 * (`settlingSoon`): just after a reload or a hang-up core may still count
 * the conversation before as open, or the deployment as full. About ten
 * seconds before the bar says so; never once `still` is false.
 */
const joinQuietly = async (
  join: () => Promise<Live | Refused | null>,
  still: () => boolean,
  tries = 0
): Promise<Live | Refused | null> => {
  const joined = await join();
  if (tries >= quietTries || !isRefused(joined) || !settlingSoon(joined)) {
    return joined;
  }
  await wait(quietTryMs);
  return still() ? await joinQuietly(join, still, tries + 1) : joined;
};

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
      // Owed no more: a press of the bar's button meanwhile opens no second one.
      unstuck();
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

const discard = (): void => {
  const before = visitStart;
  if (before === null) {
    return;
  }
  keepResting();
  update((progress) => withoutStranger(progress, before));
  keepNow();
};

/** What the conversation tells, while it is the one the page is in. */
const handlersFor = (
  count: number,
  linesBeforeJoin: number
): Parameters<typeof joinLive>[1] => {
  const mine = (): boolean => liveCount === count && on;
  return {
    segment: (segment) => {
      if (mine()) {
        liveSegment(segment);
      }
    },
    doing: (doing) => {
      if (mine()) {
        researchMetrics()?.interviewer(doing === "speaking");
        liveDoing(doing);
      }
    },
    part: (part) => {
      if (mine()) {
        livePart(part);
      }
    },
    ended: () => {
      if (mine() && summaryAgreed) {
        // They already agreed to the summary: a drop or hang-up here ends it cleanly.
        void toEnd();
        return;
      }
      if (mine() && words !== null) {
        researchMetrics()?.failure("connectionFailures");
        if (leftReading()) {
          return;
        }
        // It dropped: what was said is kept, and they are told, with a way to go
        // on; it opens again by itself once the connection is back.
        void leaveLive(true);
        notOpened(navigator.onLine ? words.dropped : words.offline, true);
        rejoinBySelf();
      }
    },
    discard: () => {
      if (mine()) {
        discard();
      }
    },
    notThem: () => {
      if (mine()) {
        // Not the person the link is for: it ends here, said on a screen of its own (page.tsx).
        void leaveLive();
        // Leaving flushes any speech that was still in progress.
        discard();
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
      if (mine() && summaryAgreed) {
        // They already agreed to the summary: even if the agent closed without a question mark
        // on the summary line, their press settles the interview.
        void toEnd();
        return;
      }
      if (mine() && !leftReading()) {
        saveSummaryBeforePause();
        void leaveLive();
        rest();
        show("idle", { line: "", said: null, sign: null });
        setStoppedNow(true);
      }
    },
    finished: () => {
      if (mine()) {
        // He summed it up, they agreed and he said goodbye: that is the end.
        void toEnd();
      }
    },
    // He writes down what was just said: checked against this conversation as heard, and kept.
    note: (noted) =>
      mine() && live !== null
        ? notedLive(noted, [...saidBefore(linesBeforeJoin), ...live.said()])
        : notNoted,
    failed: () => {
      if (mine() && words !== null) {
        researchMetrics()?.failure("connectionFailures");
        // It began, but his first line never came: no conversation. Spoken, it goes on typed;
        // typed, it is said as one that could not start.
        void leaveLive(true);
        if (liveTextOnly || voiceOnly) {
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
  // What they typed while there was none goes to him now, as their turn.
  for (const text of unsent) {
    joined.type(text);
  }
  unsent = [];
  if (joined.textOnly) {
    return;
  }
  // The conversation speaks from here: a line of the page's own still heard (the guide's last)
  // stops, so the two voices never overlap, nor his reaches the microphone.
  rest();
  if (voiceOnly) {
    joined.record(micHeld());
  }
  if (micHeld()) {
    void muteQuietly(joined, true);
  }
  liveMuting = watchMute(() => {
    followMicrophone();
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
    // Why core opened none, as core said it: a budget spent for today, not set up, withdrawn, an interview that isn't theirs.
    notOpened(joined.message, worthAgain(joined));
    return;
  }
  researchMetrics()?.failure("connectionFailures");
  // Spoken, the browser couldn't join it (no WebRTC, or it broke): it goes on typed, unless spoken only.
  if (liveTextOnly || voiceOnly) {
    notOpened(told.notStarted, true);
  } else {
    fallBackToText();
  }
};

/**
 * His first line asks the first part's question: an employee's week, a lead's anchor (what the team
 * takes care of). He never calls part for it (his prompt), so the page is there as it opens.
 */
const openFirstPart = (): void => {
  if (progressNow().phase === "open") {
    update((progress) =>
      steered(progress, {
        phase: kindNow() === "lead" ? "anchor" : "week",
        wants: progress.wants,
      })
    );
  }
};

/**
 * Whether the conversation can open as it should: spoken, with the microphone, or typed. Asked for
 * on the press that started it (page.tsx, guide.tsx), the same question still open; or now, and
 * refused, the bar at the top says why, and they type to him instead. Spoken only, it doesn't open:
 * what to do about the microphone stands in the bar, and "Try again" asks anew.
 */
const heardOrTyped = async (
  told: LoopWords,
  count: number
): Promise<boolean> => {
  if (progressNow().mode !== "talk" || (await reachMic())) {
    return true;
  }
  if (!on || liveCount !== count) {
    return false;
  }
  if (voiceOnly) {
    researchMetrics()?.failure("microphoneFailures");
    notOpened(told.micHelp[micProblem() ?? "blocked"], true);
    return false;
  }
  update((progress) => ({ ...progress, mode: "type" }));
  setSound(false);
  return true;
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
  // The one before is left first.
  await leaving;
  if (!on || liveCount !== count) {
    return;
  }
  if (!(await heardOrTyped(told, count))) {
    return;
  }
  const standing = standingOf(told);
  if (!on || liveCount !== count || standing === null) {
    return;
  }
  const now = progressNow();
  readyToJoin(now.mode !== "talk");
  const before = beforeOf(now.lines);
  hisFirst = true;
  const event = eventOf(openingEvent(now), standing.locale);
  // In another language than the last conversation, however the switch came (the page remounts
  // on a new language): he goes on in it at once.
  if (event === "language") {
    switching = "language";
  }
  // His first line, and where it stands: back after a pause or a reload, why, and the question
  // that was open.
  const { summing, ...opening } = openingFor(
    told,
    before.length > 0,
    standing.minutes
  );
  const stillCurrent = () => on && liveCount === count;
  const join = async (): Promise<Live | Refused | null> =>
    await joinLive(
      {
        event,
        ...standing,
        // What a new session doesn't know: the conversation before.
        before,
      },
      handlersFor(count, now.lines.length),
      liveTextOnly,
      { ...opening, stillCurrent }
    );
  const joined = await joinQuietly(join, stillCurrent);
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
  if (summing) {
    // It opened telling him the time is up: not again once the countdown reaches its end.
    sumUpOnJoin = false;
    toldTimeUp = true;
  }
  unstuck();
  joinedLive(joined, count);
  openFirstPart();
};

/**
 * The minutes are over, but for the time his summary takes to say (page.tsx `useClock`, at
 * `timeUpSecondsLeft`), as the owner asked (2026-11-28: one summary, never a second read-back of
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

/** How loud he is in the session now, 0 to 1: nothing outside one. */
export const liveLevels = (): { his: number } => live?.levels() ?? { his: 0 };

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
    withLine(clocked(progress), {
      from: "person",
      text: typed,
      typed: true,
    })
  );
  answeredUnnoted(typed);
  if (live === null) {
    unsent.push(typed);
    goOn();
    return;
  }
  // Before their words reach him, so his answer to them already knows where it stands.
  checkInAfterTurn();
  live.type(typed);
};

/**
 * A point they are writing in is kept with `settle` before their yes goes, or before he puts his
 * points anew; until what this returns is called.
 */
export const onSettleEdit = (settle: SettleEdit): (() => void) => {
  settleEdit = settle;
  return () => {
    if (settleEdit === settle) {
      settleEdit = null;
    }
  };
};

/** Keeps the point they are still writing in; false while that makes no sense, and stays open. */
export const settlePoint = (): boolean => settleEdit?.("stay") ?? true;

/** They agree with the summary as it stands: their yes goes to him, as said. */
export const agreeToSummary = (): void => {
  if (!settlePoint()) {
    return;
  }
  // Once: a second press (a double click) would send him a second yes.
  if (!on || words === null || state.summary === null || summaryAgreed) {
    return;
  }
  // Keep their choices through a reload during his goodbye as well.
  update((progress) => saveChoices(progress, state.summary));
  summaryAgreed = true;
  summaryGoodbyeSaid = false;
  set({
    sign: "check",
    summary: { ...state.summary, agreed: true, changing: false },
  });
  if (live === null) {
    // No live conversation to say goodbye in: finish at once instead of opening a new one.
    stopRejoining?.();
    void toEnd();
    return;
  }
  sendTyped(words.yes);
  endSummaryAfter(summaryNoReplyMs);
};

/** A conversation opens for what they want changed in his summary, which stands meanwhile. */
const converseForChange = (): void => {
  // He isn't to say it at once, over what they came to change.
  sumUpOnJoin = false;
  stopRejoining?.();
  primeRecording();
  unstuck();
  void converse();
};

/**
 * They want to change something in his summary by telling him. They type it, the microphone resting
 * on; a research interview has nothing to type in, and there he listens again. With no conversation
 * open, one opens for it, the summary standing meanwhile.
 */
export const changeSummary = (): void => {
  if (state.summary === null) {
    return;
  }
  clearSummaryEndTimer();
  summaryChanging = true;
  summaryAgreed = false;
  summaryGoodbyeSaid = false;
  // What he changes from here changes the facts: a point taken out before is no longer put back
  // as they stood then.
  set({
    summary: {
      ...state.summary,
      agreed: false,
      changing: true,
      removed: null,
    },
  });
  holdForSummary(!voiceOnly);
  // One already on its way is "thinking": never a second beside it.
  if (live === null && on && state.doing !== "thinking") {
    converseForChange();
  }
};

/** They put the box away again: the summary stands to be answered, and nothing more is listened to. */
export const closeSummaryChange = (): void => {
  if (state.summary === null) {
    return;
  }
  // What they said before still gets its answer.
  summaryChanging = state.doing === "thinking";
  set({ summary: { ...state.summary, changing: false } });
  holdForSummary(true);
};

/** What they changed in a point on the page is in the facts at once, and he knows it. */
const keepPointChange = (
  point: SummaryPoint,
  change: PointChange,
  said: string
): void => {
  update((progress) =>
    withPointChange(withoutPointChoices(progress, point), change, kindNow())
  );
  // Kept at once, as a line put right in the transcript is.
  keepNow();
  live?.nudge(
    change.changes.length > 0
      ? `${said} What you wrote down is changed with it: ${change.changes.map(({ id }) => `[${id}]`).join(" ")}.`
      : said
  );
};

/** The summary's point `id`, while it is theirs to change: the points, and which it is. */
const pointNow = (id: string) => {
  const { summary } = state;
  const at = summary?.points?.findIndex((point) => point.id === id) ?? -1;
  const point = summary?.points?.[at];
  return !on || !summary?.points || point === undefined || summary.agreed
    ? null
    : { summary, points: summary.points, at, point };
};

export const pickSummaryPoint = ({ id, choice }: SummaryPick): void => {
  const found = pointNow(id);
  if (!found || voiceOnly) {
    return;
  }
  const { summary } = found;
  const before = summary.picks ?? [];
  const picks = before.filter(
    (pick) => pick.id !== id && pick.choice !== choice
  );
  if (!before.some((pick) => pick.id === id && pick.choice === choice)) {
    if (
      !availableChoices(progressNow().facts, found.points, before)(id, choice)
    ) {
      return;
    }
    picks.push({ id, choice });
  }
  set({
    summary: {
      ...summary,
      picks,
    },
  });
};

/**
 * They put a point of the summary right on its card: it, and what he wrote down of it, say so now.
 * Words that can't be one (`isSensiblePoint`) change neither.
 */
export const editSummaryPoint = (id: string, text: string): void => {
  const found = pointNow(id);
  // As long as a fact is kept: what they agree to is what is kept.
  const kept = text.trim().slice(0, interviewLimits.fact).trim();
  if (found === null || kept === found.point.text || !isSensiblePoint(kept)) {
    return;
  }
  const { summary, points, at, point } = found;
  const { art } = point;
  keepPointChange(
    point,
    pointChange(points, at, kept, factsNow()),
    `They edited a summary card on the page from "${point.text}" to "${kept}". If the new wording is unclear or contradicts what they told you earlier, briefly ask them to clarify; otherwise, or once they agree to the summary, accept it.`
  );
  set({
    summary: { ...summary, points: points.with(at, { id, art, text: kept }) },
  });
};

/** They take a point out of the summary, and what he wrote down of it: never the last, so their yes is to something. */
export const removeSummaryPoint = (id: string): void => {
  const found = pointNow(id);
  if (found === null || found.points.length === 1) {
    return;
  }
  const { summary, points, at, point } = found;
  const change = pointChange(points, at, null, factsNow());
  keepPointChange(
    point,
    change,
    `They took "${point.text}" out of your summary on the page.`
  );
  set({
    summary: {
      ...summary,
      points: points.toSpliced(at, 1),
      picks: summary.picks?.filter((pick) => pick.id !== id),
      removed: {
        at,
        point,
        facts: change.held,
        pick: summary.picks?.find((each) => each.id === id),
      },
    },
  });
};

/** The point they took out last stands where it stood again, with its facts as they were. */
export const restoreSummaryPoint = (): void => {
  const { summary } = state;
  if (!on || !summary?.points || summary.removed === null || summary.agreed) {
    return;
  }
  const { at, point, facts, pick } = summary.removed;
  const picks = summary.picks && [...summary.picks];
  if (pick && picks && !picks.some((each) => each.choice === pick.choice)) {
    picks.push(pick);
  }
  update((progress) => ({
    ...progress,
    facts: progress.facts.map(
      (fact) => facts.find(({ id }) => id === fact.id) ?? fact
    ),
  }));
  keepNow();
  live?.nudge(
    `They put "${point.text}" back in your summary, and in what you wrote down.`
  );
  set({
    summary: {
      ...summary,
      points: summary.points.toSpliced(at, 0, point),
      picks,
      removed: null,
    },
  });
};

/** This tab, among the tabs with the same interview open (`claimTab`). */
const tabId = crypto.randomUUID();
let tabs: BroadcastChannel | null = null;

/**
 * The conversation goes on in this tab: any other tab with the same interview stops and says so,
 * with the way to take it back. In a stale tab what was sent vanished unsaid (2026-11-29).
 */
const claimTab = (): void => {
  if (!isHeld() || typeof BroadcastChannel === "undefined") {
    return;
  }
  if (tabs === null) {
    tabs = new BroadcastChannel("grasp-interview");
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

/**
 * Offline, the bar at the top says so at once and the clock stands still (it ran on with nothing
 * on screen, 2026-11-28); back online, the bar goes, and a conversation that dropped meanwhile
 * opens again by itself (`rejoinBySelf`). What they type meanwhile is kept.
 */
const watchConnection = (): void => {
  unwatchConnection?.();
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

/** Stops listening for a save refused for good (`onRefusedForGood`). */
let stopOnRefusal: (() => void) | null = null;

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
  // Nothing said from here on would be kept: he stops, and the bar says why.
  stopOnRefusal?.();
  stopOnRefusal = onRefusedForGood((message) => {
    if (!on) {
      return;
    }
    stopRejoining?.();
    void leaveLive();
    rest();
    show("idle", { line: "", said: null, sign: null });
    stuck(message, null);
  });
  claimTab();
  owed = null;
  state = idle;
  showEarly();
  unmeasure = onFirstSound((at) => {
    meter.voice(at);
  });
  // Spoken only, also where an interview was typed before.
  if (voiceOnly && progressNow().mode !== "talk") {
    update((progress) => ({ ...progress, mode: "talk" }));
  }
  const now = progressNow();
  if (
    voiceOnly &&
    inLab() &&
    now.told &&
    isTalking(now) &&
    now.mode === "talk"
  ) {
    beginResearchMetrics(window.innerWidth);
  } else {
    clearResearchMetrics();
  }
  // Rejoins and language or input switches stay in the same visit.
  visitStart ??= now;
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
 * The conversation is left. Unless `keep`, as when the copy kept elsewhere
 * took this one's place, nothing of this one is owed any more either.
 */
export const stopLoop = ({ keep = true }: { keep?: boolean } = {}): void => {
  stopRejoining?.();
  unwatchConnection?.();
  stopOnRefusal?.();
  stopOnRefusal = null;
  on = false;
  clearSummaryEndTimer();
  endingInterview = false;
  // Nor is the conversation asked ahead at "I'm ready" taken now: core is told to let it go.
  forgetWarmLive();
  void leaveLive();
  if (!keep) {
    clearResearchMetrics();
    // Nor was he told the time is up, or owed a summary at once: the conversation the copy kept
    // elsewhere opens is told so again, as its minutes say (page.tsx `useClock`).
    unsent = [];
    early = [];
    // A different copy or a new visit belongs to its own conversation.
    // In particular, the right person must be able to reopen the link.
    visitStart = null;
    setNotThem(false);
    setStoppedNow(false);
    sessionIn = null;
    switching = null;
    forgetCheckIns();
    toldTimeUp = false;
    sumUpOnJoin = false;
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
 * The conversation is left and opened anew where it stood: in another language, or typed instead
 * of out loud, or the other way round. A summary he has said stands all along, as they put it
 * right: one opens only for what they are changing in it, and while they read it, none does until
 * they want to.
 */
const openAnew = (): void => {
  if (state.summary === null || state.summary.points === null) {
    stopLoop();
    startLoop();
    return;
  }
  stopRejoining?.();
  // A new conversation never starts muted, nor holds a microphone for whoever types.
  muteMic(false);
  if (progressNow().mode !== "talk") {
    hangUp();
  }
  unstuck();
  if (leftReading()) {
    if (!navigator.onLine) {
      offline();
    }
    return;
  }
  void leaveLive(true);
  rest();
  converseForChange();
};

/**
 * What the conversation says by itself follows the language on screen.
 * Switched while it runs, he stops at once, mid-word if he must, and goes
 * on in the new language: a new conversation in it, heard and answered in
 * it. Nothing of the old language is said in the new one's voice, nor the
 * other way round. Once they agreed to his summary it only ends: his
 * goodbye is let be.
 */
export const setLoopWords = (next: LoopWords): void => {
  const was = words;
  words = next;
  if (
    on &&
    was !== null &&
    was.locale !== next.locale &&
    !summaryAgreed &&
    !endingInterview
  ) {
    openAnew();
  }
};

/** Whether the microphone is being asked for to talk again: a second press meanwhile starts nothing. */
let reachingToTalk = false;

/**
 * Back to talking, for whoever types: the microphone is asked for again, and given, the
 * conversation goes on out loud from where it is. Talking already, with the conversation dropped,
 * it is tried again at once.
 */
export const switchToTalk = async (): Promise<void> => {
  unlockAudio();
  if (progressNow().mode === "talk") {
    goOn();
    return;
  }
  if (reachingToTalk) {
    return;
  }
  reachingToTalk = true;
  const given = await reachMic();
  reachingToTalk = false;
  // Refused, the line over the box stays; paused or agreed while the browser asked, nothing is
  // opened behind their back.
  if (!given || !on || summaryAgreed || endingInterview) {
    return;
  }
  setSound(true);
  switching = null;
  update((progress) => ({ ...progress, mode: "talk" }));
  openAnew();
};

/**
 * They asked to type from now on (Stephen's `type_instead`): the conversation goes on typed, as
 * if they had chosen it, without sound, where it stood (Ruben, 2026-11-30).
 */
further.typeFromNow = (): void => {
  if (!on || voiceOnly || progressNow().mode === "type") {
    return;
  }
  update((progress) => ({ ...progress, mode: "type" }));
  setSound(false);
  switching = "type";
  openAnew();
};
