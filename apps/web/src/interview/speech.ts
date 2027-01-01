import { fromBase64 } from "@grasp-os/shared/encoding";
import type { voiceTags } from "@grasp-os/shared/interview-links";
import { speechPath } from "@grasp-os/shared/voice";
import { useEffect, useState, useSyncExternalStore } from "react";
import { z } from "zod";

import { wait } from "../core/core.ts";
import { readingSeconds } from "../onboarding/setup.ts";
import {
  allowSoon,
  clipKeyOf,
  clipsKept,
  languageNow,
  loudnessOf,
} from "../voice/clips.ts";
import { interviewCall, labInviteId } from "./api.ts";
import { scheduleOf, wordsOf } from "./spoken.ts";

// The interviewer's voice in the interview (prototype `data/voice.ts`):
// lines said through core's `POST /api/speech` for the session's
// interview, in Stephen's voice, their words lighting up as
// they are said. A line of the interview is said a sentence at a time,
// each its own clip (`sayInPieces`): a short clip is ready much sooner
// than a whole line, so he is heard sooner, and the rest is made while
// the first is said. Each clip comes as core's stream of it
// (`streamedClip`): its audio, then when its words are said. A line can
// begin before the whole of it is written, and
// the line grows on screen as the rest comes. Where there is no sound (the
// browser holds it back before a first press, the voice isn't set up, or
// they chose to go without), the words light up at the pace of speech
// instead, so a line is never lost. The onboarding's own voice
// (`src/voice/voice.ts`) says a line whole, and can be paused and told to
// wait; what both need is in `src/voice/clips.ts`.

/** How a line is said: one of the tones the voice takes. */
export type Tone = (typeof voiceTags)[number];

/** How a line is said, apart from its words, which are always in Stephen's voice: in what tone. */
export interface Voicing {
  tone: Tone | null;
}

/** How long one line may take to come. */
const fetchTimeoutMs = 15_000;

/** When each word of a line is reached, in ms from its start, and how far the line is said then. */
type Schedule = { after: number; reached: number }[];

/** The line being said: its words so far, when each is reached as far as that is known, and whether it is heard. */
export interface SaidLine {
  id: number;
  text: string;
  /** A piece not begun yet has no words in it: they wait. */
  schedule: Schedule;
  /** When it began, on the page's clock (`performance.now()`). */
  began: number;
  audible: boolean;
}

/** An event of a line as core answers it while it is made (`SpeechStreamEvent` in `@grasp-os/shared/voice`). */
const streamEventSchema = z.union([
  z.object({ audio: z.string().min(1) }),
  z.object({
    words: z.array(
      z.object({ text: z.string(), startMs: z.number(), endMs: z.number() })
    ),
  }),
  z.object({ failed: z.literal(true) }),
]);

/** A line as fetched: its sound, when there is any, and when each word is said. */
interface Clip {
  audio: AudioBuffer | null;
  /** When each word is reached: as the voice says it, or at the pace of speech where that isn't known. */
  schedule: Schedule;
  /** How long it lasts read at the pace of speech, in ms. */
  length: number;
  /** Whether all of it came: one that broke off is asked for again next time. */
  whole: boolean;
}

let saidNow: SaidLine | null = null;
const listeners = new Set<() => void>();

const setLine = (next: SaidLine | null): void => {
  saidNow = next;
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

const lineNow = (): SaidLine | null => saidNow;

/** Whether lines are said out loud: off once they chose to go on without sound. */
let soundOn = true;

/** Lines are said out loud, or only light up. */
export const setSound = (on: boolean): void => {
  soundOn = on;
};

/** Whether lines are said out loud now. */
export const soundIsOn = (): boolean => soundOn;

let context: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let samples = new Uint8Array(0);

/** The page's audio, made once: the voice goes through a level meter, for the figure and the wave. */
const audio = (): AudioContext | null => {
  if (context !== null) {
    return context;
  }
  try {
    const made = new AudioContext();
    analyser = made.createAnalyser();
    analyser.fftSize = 1024;
    samples = new Uint8Array(analyser.fftSize);
    analyser.connect(made.destination);
    context = made;
  } catch {
    context = null;
  }
  return context;
};

/**
 * Lets the page's voice be heard, on a press: the browser allows sound
 * only in answer to one, and a line said later, once a fetch came back, no
 * longer is. Never waits, and a refusal only leaves it held back, as before.
 */
export const unlockAudio = (): void => {
  const made = audio();
  if (made === null || made.state === "running") {
    return;
  }
  void (async () => {
    try {
      await made.resume();
    } catch {
      // Held back still: lines are read at the pace of speech.
    }
  })();
};

/**
 * Two short soft notes through the page's own audio, on a press: whether their speakers work,
 * with nothing fetched. The press also lets his voice be heard later.
 */
export const playTestSound = (): void => {
  unlockAudio();
  const made = audio();
  if (made === null) {
    return;
  }
  const start = made.currentTime + 0.05;
  for (const [index, hertz] of [523.25, 783.99].entries()) {
    const at = start + index * 0.22;
    const tone = made.createOscillator();
    const loudness = made.createGain();
    tone.frequency.value = hertz;
    loudness.gain.setValueAtTime(0.0001, at);
    loudness.gain.exponentialRampToValueAtTime(0.3, at + 0.02);
    loudness.gain.exponentialRampToValueAtTime(0.0001, at + 0.4);
    tone.connect(loudness).connect(made.destination);
    tone.start(at);
    tone.stop(at + 0.45);
  }
};

/** How long a text takes to read at the pace of speech, in ms. */
const readingMs = (text: string): number => readingSeconds(text) * 1000;

/** A line read at the pace of speech. */
const readingClip = (text: string): Clip => ({
  audio: null,
  schedule: scheduleOf(text, 0),
  length: readingMs(text),
  whole: false,
});

/** When each word of `text` is reached, by when the voice says it; at the pace of speech where the words don't match. */
const scheduleBy = (
  text: string,
  said: { startMs: number }[]
): Schedule | null => {
  const words = wordsOf(text);
  if (words.length !== said.length) {
    return null;
  }
  return said.map(({ startMs }, at) => ({
    after: startMs,
    reached: (words[at]?.start ?? text.length) + 1,
  }));
};

/** A line of JSON, read; `undefined` for one that isn't. */
const jsonOf = (line: string): unknown => {
  try {
    return JSON.parse(line);
  } catch {
    return undefined;
  }
};

/**
 * What a line's stream holds, read a line of JSON at a time.
 * @yields {SpeechStreamEvent} Each event as it comes in.
 */
const streamEvents = async function* streamEvents(
  body: ReadableStream<Uint8Array>
): AsyncGenerator<z.infer<typeof streamEventSchema>> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let unread = "";
  for (;;) {
    // oxlint-disable-next-line no-await-in-loop -- a stream is read a piece at a time
    const { done, value } = await reader.read();
    // The last line counts too, whether or not it ends in a new line.
    unread += `${decoder.decode(value, { stream: !done })}${done ? "\n" : ""}`;
    const lines = unread.split("\n");
    unread = lines.pop() ?? "";
    for (const line of lines) {
      const event = streamEventSchema.safeParse(jsonOf(line));
      if (event.success) {
        yield event.data;
      }
    }
    if (done) {
      return;
    }
  }
};

const joinedBytes = (pieces: Uint8Array[]): Uint8Array<ArrayBuffer> => {
  const all = new Uint8Array(
    pieces.reduce((sum, piece) => sum + piece.byteLength, 0)
  );
  let at = 0;
  for (const piece of pieces) {
    all.set(piece, at);
    at += piece.byteLength;
  }
  return all;
};

/**
 * A line as core's stream holds it: its audio, decoded once it is all
 * here, with the voice's own timing of its words. None when no sound came
 * at all.
 */
const streamedClip = async (
  text: string,
  body: ReadableStream<Uint8Array>,
  made: AudioContext
): Promise<Clip | null> => {
  const reading = readingClip(text);
  const pieces: Uint8Array[] = [];
  let schedule: Schedule | null = null;
  let whole = false;
  try {
    for await (const event of streamEvents(body)) {
      if ("audio" in event) {
        pieces.push(fromBase64(event.audio));
      } else if ("words" in event) {
        whole = true;
        schedule = scheduleBy(text, event.words);
      }
    }
  } catch {
    // It broke off: what came is said.
    whole = false;
  }
  if (pieces.length === 0) {
    return null;
  }
  return {
    audio: await made.decodeAudioData(joinedBytes(pieces).buffer),
    schedule: schedule ?? reading.schedule,
    length: reading.length,
    whole,
  };
};

/** Has core say a line; without an answer to play, it is read at the pace of speech. */
const fetchClip = async (text: string, voicing: Voicing): Promise<Clip> => {
  const reading = readingClip(text);
  const interview = interviewCall();
  const made = audio();
  if (!soundOn || interview === null || made === null) {
    return reading;
  }
  try {
    const interviewId = labInviteId();
    const response = await fetch(speechPath, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(interviewId === null ? {} : { "x-interview-id": interviewId }),
      },
      body: JSON.stringify({
        text,
        language: languageNow(),
        ...(voicing.tone === null ? {} : { tone: voicing.tone }),
        interview,
        stream: true,
      }),
      signal: AbortSignal.timeout(fetchTimeoutMs),
    });
    if (!response.ok || response.body === null) {
      return reading;
    }
    return (await streamedClip(text, response.body, made)) ?? reading;
  } catch {
    // No connection, or audio the browser can't play: the words still light up.
    return reading;
  }
};

/** The lines fetched: one that could not be heard, or broke off, is asked for again next time. */
const clips = clipsKept<Clip>(({ whole }) => whole);

/** A piece of the line being said is about to be heard: fetched now if it still waits its turn. */
const hurryPiece = (said: Line, at: number): void => {
  const piece = said.pieces[at];
  if (piece !== undefined) {
    clips.hurry(clipKeyOf(piece.text, said.voicing.tone));
  }
};

/**
 * A line fetched once per language, voice and tone. With `now`, it is about
 * to be said, and is fetched at once, not behind the lines fetched ahead.
 */
const clipOf = async (
  text: string,
  voicing: Voicing,
  now: boolean
): Promise<Clip> =>
  await clips.get(
    clipKeyOf(text, voicing.tone),
    async () => await fetchClip(text, voicing),
    now
  );

/** Fetches a line ahead, so it follows the one being said without a gap. */
export const prepare = (text: string, voicing: Voicing): void => {
  if (soundOn && text.trim() !== "") {
    void clipOf(text, voicing, false);
  }
};

/** A line's sentences, each with where it starts in the line. */
export const piecesOf = (text: string): { text: string; from: number }[] => {
  let at = 0;
  return text.split(/(?<=[.?!…])\s+/u).flatMap((each) => {
    const piece = each.trim();
    if (piece === "") {
      return [];
    }
    const from = text.indexOf(piece, at);
    at = from + piece.length;
    return [{ text: piece, from }];
  });
};

/**
 * Fetches a line ahead as it is said in pieces (`sayInPieces`), a
 * sentence each, so its first sentence is heard the moment it is said.
 */
export const prepareSentences = (text: string, voicing: Voicing): void => {
  for (const piece of piecesOf(text)) {
    prepare(piece.text, voicing);
  }
};

/** What a line's growing tells before it plays: nothing yet. */
const notYet = (): void => {
  // `play` gives it what to do.
};

/** A piece of a line, said as a clip of its own, and where it starts in the line. */
interface Piece {
  text: string;
  from: number;
}

/**
 * A line being said: its words so far, the pieces they are said in, and
 * whether more may still come. `grew` is told when more of it came, or
 * that no more will.
 */
interface Line {
  text: string;
  voicing: Voicing;
  pieces: Piece[];
  open: boolean;
  grew: () => void;
}

let lineId = 0;

/** The sound being played. */
let sounding: AudioBufferSourceNode | null = null;

/** Who waits for the line being said to be over. */
let ending: (() => void) | null = null;

const stopSound = (): void => {
  const playing = sounding;
  sounding = null;
  try {
    playing?.stop();
  } catch {
    // Already stopped.
  }
};

/** The line ends, or is cut: its sound stops and whoever waits for it goes on. */
const end = (): void => {
  stopSound();
  const done = ending;
  ending = null;
  setLine(null);
  done?.();
};

/** Line `id` is all said: it ends, unless another took its place. */
const finish = (id: number): void => {
  if (id === lineId) {
    end();
  }
};

/** Whatever is being said stops. */
export const stopSpeaking = (): void => {
  lineId += 1;
  end();
};

/** Whether line `id` can be heard: false when the browser holds sound back. */
const heardNow = async (id: number): Promise<boolean> => {
  const made = audio();
  if (made === null || analyser === null) {
    return false;
  }
  if (made.state !== "running") {
    await allowSoon(made);
  }
  return made.state === "running" && id === lineId;
};

/** Reads line `id` at the pace of speech, all of it, and on as it grows. */
const readSilently = (id: number, said: Line, began: number): void => {
  let waitingForMore = false;
  const shown = (): void => {
    setLine({
      id,
      text: said.text,
      schedule: scheduleOf(said.text, 0),
      began,
      audible: false,
    });
  };
  const read = async (): Promise<void> => {
    await wait(
      Math.max(0, readingMs(said.text) - (performance.now() - began)) + 250
    );
    if (id !== lineId) {
      return;
    }
    if (said.open) {
      waitingForMore = true;
      return;
    }
    finish(id);
  };
  said.grew = () => {
    shown();
    if (waitingForMore) {
      waitingForMore = false;
      void read();
    }
  };
  shown();
  void read();
};

/** What plays a line heard, piece after piece. */
interface Playing {
  id: number;
  said: Line;
  coming: Promise<Clip>[];
  out: AudioNode;
  made: AudioContext;
}

/** Plays line `id` heard, piece after piece: each starts as the one before ends, its words lighting up from there. */
const playHeard = (
  { id, said, coming, out, made }: Playing,
  first: Clip
): void => {
  const began = performance.now();
  const schedule: Schedule = [];
  let audible = true;
  let waitingForMore: (() => void) | null = null;
  const shown = (): void => {
    setLine({
      id,
      text: said.text,
      schedule: [...schedule],
      began,
      audible,
    });
  };
  const begin = (at: number, own: Clip): void => {
    const piece = said.pieces[at];
    if (piece === undefined) {
      return;
    }
    const since = performance.now() - began;
    schedule.push(
      ...own.schedule.map(({ after, reached }) => ({
        after: since + after,
        reached: piece.from + reached,
      }))
    );
    audible = own.audio !== null;
    shown();
    // The piece after it is needed next: it goes ahead of what is fetched ahead.
    hurryPiece(said, at + 1);
    if (own.audio === null) {
      // This piece could not be had: its words light up at the pace of speech, and the next follows.
      void (async () => {
        await wait(own.length + 150);
        if (id === lineId) {
          // oxlint-disable-next-line no-use-before-define -- a piece ends, and the next begins
          await onward(at + 1);
        }
      })();
      return;
    }
    const startedAt = performance.now();
    const playing = made.createBufferSource();
    playing.buffer = own.audio;
    playing.connect(out);
    playing.addEventListener(
      "ended",
      () => {
        if (sounding !== playing) {
          return;
        }
        sounding = null;
        void (async () => {
          // Its sound broke off before the end: the words it didn't say
          // still light up at the pace of speech before the next begins.
          const left = own.length - (performance.now() - startedAt);
          if (!own.whole && left > 0) {
            await wait(left);
          }
          if (id === lineId) {
            // oxlint-disable-next-line no-use-before-define -- a piece ends, and the next begins
            await onward(at + 1);
          }
        })();
      },
      { once: true }
    );
    sounding = playing;
    playing.start();
  };
  const onward = async (at: number): Promise<void> => {
    const next = coming[at];
    hurryPiece(said, at);
    if (next === undefined) {
      // All that is known of it is said: it ends here, or goes on once more of it comes.
      if (said.open) {
        waitingForMore = () => {
          void onward(at);
        };
      } else {
        finish(id);
      }
      return;
    }
    const own = await next;
    if (id === lineId) {
      begin(at, own);
    }
  };
  const fetchAll = said.grew;
  said.grew = () => {
    fetchAll();
    shown();
    const goOn = waitingForMore;
    waitingForMore = null;
    goOn?.();
  };
  begin(0, first);
};

/** Says line `id`, as one clip or piece after piece, each fetched as soon as it is known. */
const play = async (id: number, said: Line): Promise<void> => {
  // Ahead of what is fetched ahead: the first piece is heard as soon as it is ready. The rest is
  // made while it is said, in turn with what is fetched ahead, so a long line never asks the voice
  // for all its pieces at once; each goes first as the one before begins (`hurryPiece`).
  const coming: Promise<Clip>[] = [];
  said.grew = () => {
    for (const piece of said.pieces.slice(coming.length)) {
      coming.push(clipOf(piece.text, said.voicing, coming.length === 0));
    }
  };
  said.grew();
  const [next] = coming;
  if (next === undefined) {
    finish(id);
    return;
  }
  const first = await next;
  if (id !== lineId) {
    return;
  }
  const heard = first.audio !== null && (await heardNow(id));
  if (id !== lineId) {
    return;
  }
  const made = audio();
  if (!heard || made === null || analyser === null) {
    readSilently(id, said, performance.now());
    return;
  }
  playHeard({ id, said, coming, out: analyser, made }, first);
};

/** Says `said`, cutting whatever is being said; resolves once it is over, or cut by another. */
const start = async (said: Line): Promise<void> => {
  stopSpeaking();
  const id = lineId;
  const { promise, resolve } = Promise.withResolvers<null>();
  ending = () => {
    resolve(null);
  };
  void play(id, said);
  await promise;
};

/**
 * A line said a sentence at a time: `text` is the line as it is said by
 * now; `add` gives the whole line once it is there, and the sentences still
 * to come follow the ones said; `end` says no more comes. `over` resolves
 * once all of it is said, or it is cut.
 */
export interface Saying {
  readonly text: string;
  add: (all: string) => void;
  end: () => void;
  over: Promise<void>;
}

/**
 * Begins to say a line in pieces, a sentence each, cutting whatever is
 * being said: `first` is what is known of it, and with `done`, it is all
 * of it. On screen it is one line, growing, lighting up across its pieces.
 * Without sound, it takes the time it takes to read.
 */
export const sayInPieces = (
  first: string,
  voicing: Voicing,
  { done = false }: { done?: boolean } = {}
): Saying => {
  const said: Line = {
    text: first,
    voicing,
    pieces: piecesOf(first),
    open: !done,
    grew: notYet,
  };
  const over = start(said);
  return {
    get text() {
      return said.text;
    },
    add: (all) => {
      if (!said.open) {
        return;
      }
      // What is new is said after what was said already; a line that doesn't go on from there is said after it, all of it.
      const more = all.startsWith(said.text)
        ? all.slice(said.text.length)
        : ` ${all}`;
      if (more.trim() !== "") {
        const from = said.text.length;
        said.text += more;
        for (const piece of piecesOf(more)) {
          said.pieces.push({ text: piece.text, from: from + piece.from });
        }
      }
      said.grew();
    },
    end: () => {
      if (said.open) {
        said.open = false;
        said.grew();
      }
    },
    over,
  };
};

/**
 * Says a line in Stephen's voice as one clip, its words lighting up as
 * it is said, and comes back once it is over or cut by another. Without
 * sound, it is read at the pace of speech.
 */
export const say = async (text: string, voicing: Voicing): Promise<void> => {
  await start({
    text,
    voicing,
    pieces: text.trim() === "" ? [] : [{ text, from: 0 }],
    open: false,
    grew: notYet,
  });
};

/** How loud the voice is right now, 0 to 1: nothing while no line is heard. */
export const voiceLevel = (): number => {
  if (sounding === null || analyser === null) {
    return 0;
  }
  return Math.min(1, loudnessOf(analyser, samples) * 6);
};

/**
 * How many characters of the line being said are reached at `now` (on
 * the page's clock), from its words' own timings: -1 when `text` isn't
 * the line being said.
 */
export const reachedNow = (text: string, now: number): number => {
  const being = lineNow();
  if (being === null || being.text !== text) {
    return -1;
  }
  const since = now - being.began;
  let reached = 0;
  for (const { after, reached: at } of being.schedule) {
    if (after <= since && at > reached) {
      reached = at;
    }
  }
  return reached;
};

/** The line being said, if any. */
export const useSaying = (): SaidLine | null =>
  useSyncExternalStore(subscribe, lineNow, lineNow);

/** Tells `onReached` how far `being` is said, word by word, from when it began, until stopped. */
const lightUp = (
  being: SaidLine,
  onReached: (reached: { id: number; at: number }) => void
): (() => void) => {
  const since = performance.now() - being.began;
  const timers = being.schedule.map(({ after, reached }) =>
    window.setTimeout(
      () => {
        onReached({ id: being.id, at: reached });
      },
      Math.max(0, after - since)
    )
  );
  return () => {
    for (const timer of timers) {
      window.clearTimeout(timer);
    }
  };
};

/**
 * How many characters of `text` are said by now, while it is the line
 * being said: one past the first letter of the word being said. -1 when
 * it is not being said, and its words rest.
 */
export const useSaidOf = (text: string): number => {
  const saying = useSaying();
  const being = saying !== null && saying.text === text ? saying : null;
  const [reached, setReached] = useState({ id: 0, at: 0 });
  useEffect(
    () => (being === null ? undefined : lightUp(being, setReached)),
    [being]
  );
  if (being === null) {
    return -1;
  }
  return reached.id === being.id ? reached.at : 0;
};
