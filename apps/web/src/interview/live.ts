import type { PartialOptions, VoiceConversation } from "@elevenlabs/client";
import { checkInParts } from "@grasp-os/shared/interview-check-in";
import type { CheckInPart } from "@grasp-os/shared/interview-check-in";
import { interviewLimits } from "@grasp-os/shared/interview-links";
import { partFunction } from "@grasp-os/shared/interview-voice";
import type {
  VoiceLine,
  VoiceOpen,
  VoiceSessionJoin,
} from "@grasp-os/shared/interview-voice";
import { lazyPromise } from "@grasp-os/shared/lazy";
import { useSyncExternalStore } from "react";

import {
  closeVoice,
  discardVoice,
  farewell,
  isRefused,
  interviewRecorder,
  openVoice,
} from "./api.ts";
import type { Refused } from "./api.ts";
import { beforeLeave } from "./kept.ts";
import { micMuted } from "./mic.ts";
import type { Capture } from "./recorder.ts";
import { leadsIn, summaryChars } from "./summary-words.ts";

// The interview held as one live conversation with Grasp's ElevenLabs
// agent (core's onboarding/voice.ts), as core opens it. ElevenLabs's own
// SDK takes the microphone and plays Stephen's voice; ElevenLabs listens,
// Stephen answers there, and they can talk over him. What the conversation
// tells is handed to the loop (loop.ts) as it happens: their words and his
// as they are heard and said, what he is doing, and the part he goes to.
//
// Whoever can't or won't talk types to the same agent, in a conversation
// without sound (`textOnly`): no microphone is asked for, nothing is
// played, and his answers come as text. The agent must allow that
// override in its dashboard, or ElevenLabs refuses the conversation.
//
// The page starts the conversation with the token core asked for on
// Grasp's key, and tells the agent what is known of who it talks with as
// context. Its prompt is its own. It takes one dynamic variable,
// `{{opening}}`, placed in its first message only and never in its prompt:
// the page fills it with his first line in the language on screen. What a
// page could put there is only a line he says, never an instruction, and
// what it can cost is bound by the conversation's length, which the agent
// caps. The agent writes down
// what was said itself, as it talks, through the page's `note` tool
// (`noteFunction`): the page checks each fact against what it heard
// (loop.ts) and keeps it.
//
// Consented Research audio goes to its own private service (recorder.ts). The SDK and the
// audio transport it brings are loaded when a conversation begins, never
// with the page: they are large, and only a talk needs them. Where the
// recording is required, none is opened where it can't run, and a spoken
// conversation is joined only once its recording runs: until then their
// microphone is muted, his voice silent and the page told nothing, and it
// ends at once, quietly, when the recording fails. The page pauses on the
// recorder's own failure, and nothing is said, heard or kept unrecorded.

/** What the session says Stephen is doing. */
export type LiveDoing =
  | "initializing"
  | "idle"
  | "listening"
  | "thinking"
  | "speaking";

/** A stretch of the conversation as it is heard: all its words so far. */
export interface LiveSegment {
  id: string;
  from: "person" | "stephen";
  text: string;
  /** No more of it comes. */
  final: boolean;
}

/** What the session tells, as it happens. */
export interface LiveHandlers {
  segment: (segment: LiveSegment) => void;
  doing: (doing: LiveDoing) => void;
  /**
   * Stephen goes to another part of the interview (`partFunction`), his pass over the other areas
   * of their work (`others`) included.
   */
  part: (part: CheckInPart) => void;
  /**
   * Stephen writes down what was just said (`noteFunction`), with what the
   * agent sent, unchecked: what is kept of it is checked against what the
   * page heard. Answers what the agent is told back.
   */
  note: (noted: unknown) => string;
  /** It ended without the page closing it: dropped, or it broke off. */
  ended: () => void;
  /** Stephen ended it himself after his summary and goodbye: the interview is through. */
  finished: () => void;
  /**
   * Stephen heard it isn't the person the interview is for, said so, and the
   * conversation ended (`notThemFunction`): nothing of it is theirs to keep.
   */
  notThem: () => void;
  /** Remove a stranger’s words as soon as the tool fires, even if the page leaves during the goodbye. */
  discard: () => void;
  /**
   * They want to stop for now (ill, called away, had enough): Stephen asked
   * whether they are sure, heard yes, said they can carry on any time with
   * the same interview, and the conversation ended (`stopFunction`). What was
   * said is theirs and kept; the interview waits, paused.
   */
  stopped: () => void;
  /**
   * Whether his summary is up for them to read and answer: saying nothing
   * then, their microphone muted, is no sign that nobody is there.
   */
  reading: () => boolean;
  /**
   * They asked to type from now on, and Stephen said he'd go on in writing (`typeFunction`): the
   * page goes on typed, once his line is said.
   */
  typeInstead: () => void;
  /**
   * It began, but Stephen never said his first line: the provider refused
   * part of it, or said nothing in time. The session is closed already.
   */
  failed: () => void;
}

/** A conversation the page is in. */
export interface Live {
  /** What core is sent back with the close. */
  pass: string;
  /** Held without sound: they type, and his answers come as text. */
  textOnly: boolean;
  /** The conversation as the page heard it: what his notes are checked against. */
  said: () => VoiceLine[];
  /** Hands what they typed to Stephen in the conversation, as their turn. */
  type: (text: string) => void;
  /** They are typing: he waits for it, and doesn't ask whether they are still there. */
  typing: () => void;
  /** Tells him something mid-conversation, as context, not as their words: time is up. */
  nudge: (note: string) => void;
  record: (muted: boolean) => void;
  setMuted: (muted: boolean) => Promise<void>;
  /**
   * Stops his voice here at once, or lets it be heard again: what is
   * said in the room goes on, but nothing of it is played.
   */
  hush: (hushed: boolean) => void;
  /** How loud he is, 0 to 1, as the conversation plays him now. */
  levels: () => { his: number };
  /** Ends the conversation; again does nothing. */
  close: () => Promise<void>;
}

const isPart = (value: unknown): value is CheckInPart =>
  checkInParts.some((part) => part === value);

/**
 * How long his first line may take to come once the conversation began,
 * in ms: past it, the conversation counts as failed.
 */
const firstLineMs = 10_000;

/** What a client tool answers ElevenLabs: that the page took it. */
const tookIt = "ok";

/**
 * The agent's client tool for writing down what was just said, as it
 * talks: the facts and the changes to facts from before, in the shape the
 * notes are checked in (@grasp-os/shared/interview-turn `notesSchema`). Set
 * on the agent in its dashboard with the definition the pull request that
 * added it gives, which expects a response: what the page kept.
 */
export const noteFunction = "note";
/**
 * The agent's client tool for whoever isn't the person the interview is for:
 * it calls it, says it can't go on with them, and ends the call.
 */
export const notThemFunction = "not_the_person";
/**
 * The agent's client tool for someone who wants to stop for now: once they
 * said yes to "are you sure?", it calls it, says goodbye for now, and the
 * call ends.
 */
export const stopFunction = "stop_for_now";
/**
 * The agent's client tool for someone who asks to type from now on: it calls it as it says it
 * goes on in writing, and the page goes on typed once that line is said.
 */
export const typeFunction = "type_instead";
/** How a language asks to type: the wish, words that may stand after it, the typing itself, and what may still follow. */
const typeWishes = [
  {
    wish: "i (?:actually |really |just )?(?:want to|wanna|would (?:like to|prefer(?: to)?|rather)|prefer(?: to)?)|i'd (?:(?:like|love|prefer) to|prefer|rather)|let me|let's|(?:can|could|may) (?:i|we)",
    between: "just|rather|also|please|actually|really|maybe",
    typing: "type(?: my answers)?|type it(?= instead)|typing|switch to typing",
    after:
      "instead(?: of (?:talking|speaking))?|than (?:talk|speak)|from now on|now|then|please",
  },
  {
    wish: "ik (?:wil|wilde|zou)|(?:mag|kan|zou) ik|(?:kunnen|zullen) we|laat me|laten we|liever",
    between:
      "graag|liever|gewoon|nu|maar|ook|even|dan|eigenlijk|verder|toch|willen",
    typing: "typen|tikken",
    after:
      "alsjeblieft|graag|nu|vanaf nu|(?:in plaats van|dan) (?:praten|spreken)",
  },
  {
    wish: "ich (?:möchte|will|würde)|(?:kann|darf|könnte) ich|können wir|lass mich|lieber",
    between: "lieber|gerne?|jetzt|einfach|auch|doch|bitte|weiter|stattdessen",
    typing: "tippen",
    after:
      "bitte|jetzt|ab jetzt|(?:als|(?:an)?statt)(?: zu)? (?:reden|sprechen)",
  },
  {
    wish: "quiero|prefiero|preferiría|puedo|podría|déjame|me gustaría",
    between: "mejor|ahora|solo",
    typing: "teclear|escribir(?= en vez| a partir)",
    after: "en vez(?: de hablar)?|a partir de ahora|ahora|mejor|por favor",
  },
  {
    wish: "je (?:veux|voudrais|préfère|préférerais)|(?:est-ce que )?je peux|puis-je|laissez-moi|laisse-moi",
    between: "plutôt|juste|bien|maintenant",
    typing: "taper",
    after:
      "plutôt|maintenant|à la place|au clavier|(?:au lieu de|plutôt que(?: de)?) parler|s'il (?:vous|te) plaît",
  },
] as const;

/** The one reason that may stand beside the ask: any other could be about their work. */
const tired =
  "i'm tired(?: of talking)?|ik ben moe|ich bin müde|je suis fatiguée?|estoy cansad[oa]";

/** What may end the ask, besides that. */
const afterAsk = "ok|okay|oké|stephen|thanks|thank you";

/** What may stand before the wish, besides that: a hesitation, or a word that starts a sentence. */
const beforeWish =
  "uhm?|um|h+m+|eh|euh|oh|hey|hi|hé|ok|okay|oké|yes|yeah|no|sorry|so|well|and|but|actually|please|stephen|i|i think|ja|nee|en|maar|eigenlijk|ik|nein|und|aber|also|ich|sí|pues|pero|oui|non|mais|alors";

/**
 * Asking out loud to type instead, in the languages of the interview: a
 * sentence that starts with the wish and says no more than the typing, or
 * that they are tired. So typing as a part of their work ("I want to type
 * the orders over", "when they call, I type it") is no ask. The page's own
 * ear for it, beside the agent's tool, so a spoken "I wanna type instead"
 * always switches (Ruben, 2026-11-30).
 */
const typeAsks = typeWishes.map(
  ({ wish, between, typing, after }) =>
    new RegExp(
      `^(?:(?:${beforeWish}|${tired}),? )*(?:${wish}),? (?:(?:${between}),? )*(?:${typing})(?:,? (?:${after}))*(?:,? (?:${tired}|${afterAsk}))*$`,
      "iu"
    )
);

/** The longest turn, in words, taken for an ask: longer ones tell of their work, and are the agent's to judge. */
const typeAskWordsMost = 12;

/** Whether what they said, a short turn, asks to type instead of talk. */
export const asksToType = (said: string): boolean =>
  said.trim().split(/\s+/u).length <= typeAskWordsMost &&
  said
    .replaceAll("’", "'")
    .split(/[.!?¿¡;:…]+/u)
    .map((sentence) => sentence.trim().replaceAll(/\s+/gu, " "))
    .some((sentence) => typeAsks.some((ask) => ask.test(sentence)));

/** However his line goes, how long after the call the page goes on typed, at most, in ms. */
const typeAtMostMs = 6000;
/**
 * Their turns that held no words in a row, after which the page ends the
 * conversation as stopped for now: Stephen asking "are you there?" without
 * end only spends the voice (Ruben). They carry on from the paused screen.
 */
const quietTurnsMost = 3;
/** However the turns go, how long without a word or a key from them before it ends the same way, in ms. */
const quietMostMs = 150_000;
/** A turn the agent heard as theirs that holds no words: silence, or its "...". */
const isQuiet = (message: string): boolean => /^[\s.…]*$/u.test(message);
/** How long the agent must stay quiet before his turn counts as over, in ms: his breaths mid-sentence are shorter. */
const turnEndsMs = 700;
/** A summary of his, seen without `part("readback")`: at least this long, after at least these many turns of theirs. */
const summaryLineChars = 200;
const summaryAfterTurns = 1;

/** After his last line to them, how long until the page ends it if the agent hasn't, in ms. */
const notThemAfterMs = 1500;
/** Typed, how long his last line is given to be read before the page ends it: per character, and at most. */
const readMsPerChar = 40;
const readMostMs = 8000;
/** However it goes, how long after he knew until it is ended, in ms. */
const notThemAtMostMs = 20_000;

/** What starts a conversation with the agent: the SDK's own, loaded once it is needed (`loadAgentSdk`). */
export type StartAgent = (
  options: PartialOptions
) => Promise<
  Pick<
    VoiceConversation,
    | "sendContextualUpdate"
    | "sendUserMessage"
    | "sendUserActivity"
    | "setMicMuted"
    | "setVolume"
    | "getOutputVolume"
    | "endSession"
  >
>;

/** Where ElevenLabs holds a conversation whose token was asked at its EU residency host. */
const euResidency = {
  origin: "wss://api.eu.residency.elevenlabs.io",
  livekitUrl: "wss://livekit.rtc.eu.residency.elevenlabs.io",
} as const;

/**
 * The SDK, over WebRTC, with its audio worklets served from this site: the
 * page's policy lets scripts come from nowhere else, and refuses them
 * inline.
 */
const loadSdk = async (): Promise<StartAgent> => {
  const [{ Conversation }, raw, concat] = await Promise.all([
    import("@elevenlabs/client"),
    import("@elevenlabs/client/worklets/rawAudioProcessor.js?url"),
    import("@elevenlabs/client/worklets/audioConcatProcessor.js?url"),
  ]);
  return async (options) =>
    await Conversation.startSession({
      ...options,
      workletPaths: {
        rawAudioProcessor: raw.default,
        audioConcatProcessor: concat.default,
      },
    });
};

/** Loaded once; a load that failed is tried again by whoever asks next. */
const loadAgentSdk = lazyPromise(loadSdk);

/** Fetches the SDK ahead, while the guide plays: the conversation then opens without waiting for its code. */
export const warmAgent = (): void => {
  void (async () => {
    try {
      await loadAgentSdk();
    } catch {
      // Fetched again when the conversation opens.
    }
  })();
};

/**
 * How the page opens the agent's conversation: his first line (the
 * agent's `{{opening}}`, its one dynamic variable; null keeps the agent's
 * own), and what is known of where the interview stands, told after
 * core's context.
 */
export interface AgentOpening {
  /** A pause, deletion or a newer call invalidates a pending connection. */
  stillCurrent?: () => boolean;
  line: string | null;
  note: string | null;
}
const noOpening: AgentOpening = { line: null, note: null };

// The SDK takes its own microphone during setup and offers no abort signal.
// Keep a cancelled join visible until the SDK gives us a handle and closes it.
let connecting = 0;
const connectionListeners = new Set<() => void>();
const followConnection = (notify: () => void) => {
  connectionListeners.add(notify);
  return () => {
    connectionListeners.delete(notify);
  };
};
const changeConnecting = (delta: 1 | -1, textOnly: boolean) => {
  if (textOnly) {
    return;
  }
  connecting += delta;
  for (const notify of connectionListeners) {
    notify();
  }
};
export const voiceConnecting = () => connecting > 0;
export const useVoiceConnecting = () =>
  useSyncExternalStore(followConnection, voiceConnecting, () => false);

/**
 * Joins the conversation core opened with the agent, started by `start`;
 * null when it can't be. With `textOnly`, without sound: they type.
 */
export const joinAgent = async (
  join: VoiceSessionJoin,
  page: LiveHandlers,
  textOnly: boolean,
  start?: StartAgent,
  opening: AgentOpening = noOpening
): Promise<Live | null> => {
  const capture = textOnly ? null : interviewRecorder().requiredCapture();
  const recorded = capture !== null;
  /** What the page is told while the recording it needs doesn't run yet: told once it does, never if it doesn't. */
  let unrecorded: (() => void)[] | null = recorded ? [] : null;
  const later =
    <A extends unknown[]>(tell: (...args: A) => void) =>
    (...args: A): void => {
      if (unrecorded === null) {
        tell(...args);
      } else {
        unrecorded.push(() => {
          tell(...args);
        });
      }
    };
  const on: LiveHandlers = {
    segment: later(page.segment),
    doing: later(page.doing),
    part: later(page.part),
    note: (noted) => {
      if (unrecorded === null) {
        return page.note(noted);
      }
      unrecorded.push(() => {
        page.note(noted);
      });
      return tookIt;
    },
    ended: later(page.ended),
    finished: later(page.finished),
    notThem: later(page.notThem),
    discard: later(page.discard),
    stopped: later(page.stopped),
    reading: page.reading,
    typeInstead: later(page.typeInstead),
    failed: later(page.failed),
  };
  let closed = false;
  let recording: Capture | null = null;
  /** The conversation as heard here: what his notes are checked against. */
  const said: VoiceLine[] = [];
  /** Their stretch being heard now, and how many came before. */
  let theirs = 0;
  let hisCount = 0;
  /** What they typed last, not yet heard back from the agent, if it echoes it. */
  let typed: string | null = null;
  let heardAgent = false;
  // The transcript can arrive while a recorded call is still muted.
  const begun = () => heardAgent;
  /**
   * Their turns as he asks about his summary, and again at
   * every summary he says (a long line of his, well into the conversation, ending in a question
   * whether it is right), also one said without that call (a simulated interview, 2026-11-28) and
   * each one said again after they put something right. His hang-up is the end only once they
   * answered his latest summary: never while it is unanswered, so nothing is agreed for them.
   */
  let summaryAt: number | null = null;
  // A part is only a navigation signal. It can arrive before his first question
  // or after the summary itself. It cannot turn a refusal to start into agreement.
  let readingBack = false;
  /** Their turns so far in this conversation, typed or said: the summary is seen against them. */
  let turns = 0;
  const asksAboutSummary = (line: string): boolean => {
    if (!line.endsWith("?")) {
      return false;
    }
    // A follow-up after a correction can be short. Before the summary,
    // a long question alone is still just a question.
    if (summaryAt !== null) {
      return true;
    }
    if (readingBack) {
      return line.length >= summaryChars && leadsIn.test(line);
    }
    return (
      turns >= summaryAfterTurns &&
      line.length >= summaryLineChars &&
      leadsIn.test(line)
    );
  };
  /** Ends a conversation his first line never came in: set once it began. */
  let fail: (() => void) | null = null;
  /**
   * The agent's own words for their turn so far, while they talk (its `tentative_user_transcript`):
   * the same ear that writes their turn down, so the same quality. Our own
   * ear only tells the agent they are talking, so it waits for them (loop.ts `overhearLive`).
   */
  let tentative = "";
  /** Their turn's words so far, over the box, as the agent hears them. */
  const showOverheard = (): void => {
    on.segment({
      id: `you-${theirs}`,
      from: "person",
      text: tentative,
      final: false,
    });
  };
  /** The agent took their turn up: its words for it are the turn's now. */
  const takeUpOverheard = (): void => {
    tentative = "";
  };
  const keep = (line: VoiceLine): void => {
    said.push({
      from: line.from,
      text: line.text.slice(0, interviewLimits.line),
      ...(line.typed === true ? { typed: true as const } : {}),
    });
    if (said.length > interviewLimits.lines) {
      said.splice(0, said.length - interviewLimits.lines);
    }
  };
  /**
   * How he is ending it himself, once he said his last line: it isn't them, or they stop for
   * now. It ends then, and the page says why.
   */
  let ending: "notThem" | "stopped" | null = null;
  /** They asked to type from now on: once his line is said, the page goes on typed. */
  let toType: number | undefined;
  let typeAsked = false;
  const goTyped = (): void => {
    window.clearTimeout(toType);
    if (typeAsked && !closed && ending === null) {
      typeAsked = false;
      on.typeInstead();
    }
  };
  let endNotThem: (() => void) | null = null;
  let notThemTimer: number | undefined;
  /** Their turns without words in a row, and when they last said or typed anything. */
  let quietTurns = 0;
  let heardAt = performance.now();
  /** When his summary was last up for them to read: their quiet counts from there. */
  let readAt = heardAt;
  let quietWatch: number | undefined;
  let firstLineTimer: number | undefined;
  const listenForAgent = () => {
    recording?.onFirstAgentAudio(() => {
      window.clearTimeout(firstLineTimer);
      heardAgent = true;
    });
  };
  const heardThem = (): void => {
    quietTurns = 0;
    heardAt = performance.now();
  };
  /** Nobody answers: it ends now, as stopped for now, whatever he is saying. */
  const stopQuiet = (): void => {
    if (closed) {
      return;
    }
    ending ??= "stopped";
    endNotThem?.();
  };
  /** A turn of theirs without words: after a few, it stops for now, but never over his summary. */
  const heardNothing = (): void => {
    quietTurns = on.reading() ? 1 : quietTurns + 1;
    if (quietTurns >= quietTurnsMost) {
      stopQuiet();
    }
  };
  const endAs = (how: "notThem" | "stopped"): void => {
    if (how === "stopped") {
      on.stopped();
    } else {
      on.notThem();
    }
  };
  /** His turn ends once the agent has been quiet this long, not at each breath. */
  let listeningSoon: number | undefined;
  const canJoin = () =>
    !closed &&
    opening.stillCurrent?.() !== false &&
    (!recorded || capture.current());
  changeConnecting(1, textOnly);
  try {
    const startSession = start ?? (await loadAgentSdk());
    if (!canJoin()) {
      return null;
    }
    const conversation = await startSession({
      // Spoken, over WebRTC with a token; typed, over a WebSocket with a signed address, which
      // ElevenLabs's text-only conversations need: over WebRTC, without a microphone published,
      // the agent answered his first line and then nothing, and hung up some 20 s in.
      ...("signedUrl" in join
        ? { signedUrl: join.signedUrl, connectionType: "websocket" as const }
        : {
            conversationToken: join.conversationToken,
            connectionType: "webrtc" as const,
            // The token is of the host core asked it at: joined in the EU, the audio stays there.
            ...(join.location === "eu-residency" ? euResidency : {}),
          }),
      // Without sound the SDK asks for no microphone, and the agent sends text alone.
      textOnly,
      // Mute at the first point the SDK exposes controls. An abandoned join
      // is closed below and never delivers a turn to the interview.
      ...(recorded
        ? {
            onConversationCreated: (created) => {
              created.setMicMuted(true);
              created.setVolume({ volume: 0 });
            },
          }
        : {}),
      // The agent's own prompt stands: no overrides. What is known of them comes as context.
      stripAudioTags: true,
      // His first line, in the language on screen: the one variable, in the agent's first message only.
      ...(opening.line === null
        ? {}
        : { dynamicVariables: { opening: opening.line } }),
      clientTools: {
        // He writes down what was just said: the page checks it against what it heard, and keeps it.
        [noteFunction]: (parameters: unknown) =>
          closed || ending !== null ? tookIt : on.note(parameters),
        // He goes to another part: the page follows.
        [partFunction]: (parameters: unknown) => {
          const part =
            typeof parameters === "object" &&
            parameters !== null &&
            "part" in parameters
              ? parameters.part
              : null;
          if (!closed && ending === null && isPart(part)) {
            readingBack = part === "readback";
            on.part(part);
          }
          return tookIt;
        },
        // Not the person the interview is for: he says so, and it ends, never as a failure.
        [notThemFunction]: () => {
          if (!closed && ending !== "notThem") {
            ending = "notThem";
            recording?.discard();
            // What was already sent of it goes too, told now: the page may go during his goodbye.
            discardVoice(join.pass);
            window.clearTimeout(notThemTimer);
            on.discard();
            // Typed, his last line comes whole and is soon read: no voice to wait out.
            notThemTimer = window.setTimeout(
              () => {
                endNotThem?.();
              },
              textOnly ? readMostMs : notThemAtMostMs
            );
          }
          return tookIt;
        },
        // They want to type from now on: once he said so, the page goes on typed.
        [typeFunction]: () => {
          if (!closed && !textOnly && ending === null && !typeAsked) {
            typeAsked = true;
            toType = window.setTimeout(goTyped, typeAtMostMs);
          }
          return tookIt;
        },
        // They want to stop for now, and said yes when he asked: his goodbye, then it ends, paused.
        [stopFunction]: () => {
          if (!closed && ending === null) {
            ending = "stopped";
            // Typed, his last line comes whole and is soon read: no voice to wait out.
            notThemTimer = window.setTimeout(
              () => {
                endNotThem?.();
              },
              textOnly ? readMostMs : notThemAtMostMs
            );
          }
          return tookIt;
        },
      },
      onStatusChange: ({ status }) => {
        if (status === "disconnecting" || status === "disconnected") {
          recording?.stop();
        }
        if (!closed && status === "connecting") {
          on.doing("initializing");
        }
      },
      onModeChange: ({ mode }) => {
        window.clearTimeout(listeningSoon);
        if (closed || mode === "speaking") {
          // Without sound he never speaks: what he does follows his lines (`onMessage`).
          if (!closed && !textOnly) {
            on.doing("speaking");
          }
          return;
        }
        // A breath in the middle of what he says isn't the end of his turn: only a silence
        // that lasts is (the owner's ask, 2026-11-27).
        listeningSoon = window.setTimeout(() => {
          if (closed) {
            return;
          }
          if (!textOnly) {
            on.doing("listening");
          }
          // He said he goes on in writing: now it does.
          goTyped();
          // His last line to whoever isn't them is said: if the agent doesn't end it, the page does.
          if (ending !== null) {
            window.clearTimeout(notThemTimer);
            notThemTimer = window.setTimeout(() => {
              endNotThem?.();
            }, notThemAfterMs);
          }
        }, turnEndsMs);
      },
      onIncomingEvent: (event: unknown) => {
        // Their words as they are heard, before the agent settles on them.
        if (
          closed ||
          ending !== null ||
          typeof event !== "object" ||
          event === null ||
          !("type" in event) ||
          event.type !== "tentative_user_transcript" ||
          !("tentative_user_transcription_event" in event)
        ) {
          return;
        }
        const heard = event.tentative_user_transcription_event;
        const text =
          typeof heard === "object" &&
          heard !== null &&
          "user_transcript" in heard &&
          typeof heard.user_transcript === "string"
            ? heard.user_transcript
            : "";
        // An empty guess says nothing: what stands stays.
        if (text.trim() !== "") {
          heardAt = performance.now();
          tentative = text.trim();
          showOverheard();
        }
      },
      onMessage: ({ role, message }) => {
        if (closed || (ending !== null && role === "user")) {
          return;
        }
        // His goodbye can repeat a stranger's words. In a typed call
        // there is no voice to wait for once that message arrives.
        if (ending === "notThem") {
          if (textOnly) {
            endNotThem?.();
          }
          return;
        }
        if (role === "user") {
          if (isQuiet(message)) {
            // Nothing said: no line of theirs.
            heardNothing();
            return;
          }
          heardThem();
          // They asked out loud to type from now on: once his answer is said, it goes on typed,
          // whether or not his agent has the tool for it.
          if (
            !textOnly &&
            ending === null &&
            !typeAsked &&
            asksToType(message)
          ) {
            typeAsked = true;
            toType = window.setTimeout(goTyped, typeAtMostMs);
          }
          if (typed !== null && message.trim() === typed) {
            // What they typed, heard back: it stands already.
            typed = null;
            return;
          }
          keep({ from: "person", text: message });
          turns += 1;
          // The agent's settled words for their turn take the place of its guess at them.
          takeUpOverheard();
          on.segment({
            id: `you-${theirs}`,
            from: "person",
            text: message,
            final: true,
          });
          theirs += 1;
          // Heard: he thinks of his answer until his voice comes.
          on.doing("thinking");
          return;
        }
        if (!recorded) {
          heardAgent = true;
        }
        if (asksAboutSummary(message.trim())) {
          summaryAt = turns;
        }
        keep({ from: "stephen", text: message });
        on.segment({
          id: `his-${hisCount}`,
          from: "stephen",
          text: message,
          final: true,
        });
        hisCount += 1;
        if (textOnly) {
          // His line stands, whole: their turn.
          on.doing("listening");
          if (ending !== null) {
            // Typed, nothing says when his last line is over (no turn of his voice to end): once it
            // has had time to be read, the page ends it, if the agent hasn't.
            window.clearTimeout(notThemTimer);
            notThemTimer = window.setTimeout(
              () => {
                endNotThem?.();
              },
              Math.min(
                readMostMs,
                notThemAfterMs + message.length * readMsPerChar
              )
            );
          }
        }
      },
      onAgentResponseCorrection: ({ corrected_agent_response }) => {
        // Talked over: what was said of his line is what was played.
        const at = said.findLastIndex(({ from }) => from === "stephen");
        if (!closed && at !== -1) {
          said[at] = {
            from: "stephen",
            text: corrected_agent_response.slice(0, interviewLimits.line),
          };
        }
      },
      onError: () => {
        // Provider errors can contain what was said.
        console.warn("[interview] Conversation error");
        if (!begun()) {
          fail?.();
        }
      },
      onDisconnect: (details) => {
        recording?.stop();
        window.clearTimeout(firstLineTimer);
        window.clearInterval(quietWatch);
        if (!closed) {
          closed = true;
          window.clearTimeout(notThemTimer);
          if (ending !== null) {
            // Not them, or stopping for now: it ends here, however it ended.
            endAs(ending);
            return;
          }
          if (begun() && quietTurns > 0) {
            // He hung up on a silence (the agent's own "nobody there"): stopped for now, never the end.
            endAs("stopped");
            return;
          }
          if (begun() && details.reason === "agent") {
            if (
              summaryAt !== null &&
              turns > summaryAt &&
              performance.now() - heardAt <= quietMostMs
            ) {
              // He summed it up, they answered, he said goodbye and ended it: the interview is through.
              on.finished();
            } else {
              // He hung up before any summary (a timeout of the agent's, or it broke off), or long
              // after their last word: never the end of the interview, nor anything agreed to.
              // It waits for them, paused.
              endAs("stopped");
            }
            return;
          }
          // Dropped from the other side.
          on.ended();
        }
      },
    });
    const hangUp = async (): Promise<void> => {
      try {
        await conversation.endSession();
      } catch {
        // Nothing more to let go of: the agent ends it by itself.
      }
    };
    let closing: Promise<void> | undefined;
    const close = async (): Promise<void> => {
      recording?.stop();
      window.clearTimeout(firstLineTimer);
      window.clearInterval(quietWatch);
      if (!closed) {
        closed = true;
        closing = hangUp();
      }
      // A terminal tool can start the hang-up. The loop waits on the
      // same hang-up before telling core to settle this conversation.
      await closing;
    };
    if (!canJoin()) {
      await close();
      return null;
    }
    if (recorded) {
      // Nothing is heard, either way, until recording starts.
      conversation.setMicMuted(true);
      conversation.setVolume({ volume: 0 });
      recording = interviewRecorder().record(
        conversation,
        join.pass,
        micMuted(),
        () => {
          if (interviewRecorder().required()) {
            void close();
          }
        }
      );
      const started = await recording?.started;
      if (!canJoin() || !capture.canUnmute(started)) {
        await close();
        return null;
      }
      conversation.setMicMuted(micMuted());
      conversation.setVolume({ volume: 1 });
      listenForAgent();
      const told = unrecorded ?? [];
      unrecorded = null;
      for (const tell of told) {
        tell();
      }
    }
    // Long without a word or a key from them, however the turns went: it stops for now too.
    // Counted from when they were done with his summary, not while they read it.
    quietWatch = window.setInterval(() => {
      if (on.reading()) {
        readAt = performance.now();
      } else if (
        !closed &&
        performance.now() - Math.max(heardAt, readAt) > quietMostMs
      ) {
        stopQuiet();
      }
    }, 5000);
    endNotThem = () => {
      if (closed) {
        return;
      }
      window.clearTimeout(notThemTimer);
      void close();
      endAs(ending ?? "notThem");
    };
    // What is known of them, and where they left off: the agent's own prompt does the rest.
    const context = [join.context, opening.note ?? ""]
      .filter((part) => part !== "")
      .join("\n\n");
    if (context !== "") {
      conversation.sendContextualUpdate(context);
    }
    // Begun, but without his first line, it is no conversation: closed, and the page goes on without it.
    fail = () => {
      if (closed || begun() || ending !== null) {
        return;
      }
      console.warn("[interview] Stephen's first line never came");
      void close();
      on.failed();
    };
    firstLineTimer = window.setTimeout(() => {
      fail?.();
    }, firstLineMs);
    return {
      pass: join.pass,
      textOnly,
      said: () => [...said],
      levels: () => ({ his: closed ? 0 : conversation.getOutputVolume() }),
      type: (text) => {
        if (closed || ending !== null) {
          return;
        }
        typed = text.trim();
        // Typed turns count as theirs too (they never come back as a spoken one): without it a
        // typed interview's summary was never seen, and his goodbye paused it (2026-11-28).
        turns += 1;
        heardThem();
        keep({ from: "person", text: typed, typed: true });
        try {
          conversation.sendUserMessage(typed);
        } catch {
          // A socket closing as it is sent throws at once: the conversation's end or fallback settles it.
        }
        on.doing("thinking");
      },
      nudge: (note) => {
        if (closed) {
          return;
        }
        try {
          conversation.sendContextualUpdate(note);
        } catch {
          // A socket closing as it is sent throws at once: what it told him only helps, and the
          // conversation's own end is told by its callbacks.
        }
      },
      typing: () => {
        heardThem();
        if (!closed) {
          conversation.sendUserActivity();
        }
      },
      // A conversation without sound has no microphone to mute and no voice to hush.
      record: (muted) => {
        if (!closed && !textOnly && ending === null) {
          if (recording) {
            recording.mute(muted);
          } else {
            recording = interviewRecorder().record(
              conversation,
              join.pass,
              muted
            );
          }
        }
      },
      setMuted: async (muted) => {
        recording?.mute(muted);
        if (!closed && !textOnly) {
          conversation.setMicMuted(muted);
        }
        await Promise.resolve();
      },
      hush: (hushed) => {
        if (!closed && !textOnly) {
          conversation.setVolume({ volume: hushed ? 0 : 1 });
        }
      },
      close,
    };
  } catch {
    closed = true;
    return null;
  } finally {
    changeConnecting(-1, textOnly);
  }
};

/** What opens a conversation, as the page asks core for it. */
type OpenRequest = Omit<VoiceOpen, "textOnly">;

/**
 * A conversation's opening asked of core ahead (`warmLive`), for the one
 * the page is about to join: one at a time, taken once. Core holds the
 * conversation's minutes from the moment it answers, and its token holds a
 * few minutes, so one not taken in time is let go of and opened anew.
 */
interface Warm {
  /** What it was asked for: the conversation it opens, but the minutes, which move on meanwhile. */
  key: string;
  /** When it was asked for, on the page's clock. */
  at: number;
  opened: Promise<VoiceSessionJoin | null>;
  /** Once `opened` settles with a join, returns its pass so `pagehide` can send the farewell synchronously. */
  pass: () => string | undefined;
}

/** How long an opening asked ahead is taken, in ms: well inside the token's few minutes. */
const warmMs = 50_000;
/**
 * Whether an opening asked ahead was let go of on this page: none is asked
 * ahead again. One let go of holds a whole conversation's minutes against
 * the interview's day until core finds it never started (10 minutes on),
 * and an interview has room for two at once (core's voice.ts
 * `conversationsRoom`): with the one it then opens, never more.
 */
let letGoOnce = false;
let warm: Warm | null = null;
/**
 * The openings asked ahead being let go of: until core was told, a
 * conversation opened could find the one let go of still held
 * (`interview.voice_elsewhere`), so it waits for them.
 */
let lettingGo: Promise<void> | null = null;

/** What a conversation is opened for, as far as an opening asked ahead must match it. */
const warmKeyOf = (request: OpenRequest, textOnly: boolean): string =>
  JSON.stringify([
    request.locale,
    textOnly,
    request.event,
    request.phase,
    request.adding,
    request.facts,
    request.before,
  ]);

/**
 * Lets go of an opening asked ahead: core is told, if it opened one, so it
 * settles it. Resolves once it was told, with whatever else was let go of
 * before.
 */
const letGo = async (left: Warm): Promise<void> => {
  letGoOnce = true;
  const before = lettingGo;
  const told = (async (): Promise<void> => {
    await before;
    const opened = await left.opened;
    if (opened !== null) {
      // Not told, core finds it never started and gives back what it held.
      await closeVoice(opened.pass);
    }
  })();
  lettingGo = told;
  try {
    await told;
  } finally {
    if (lettingGo === told) {
      lettingGo = null;
    }
  }
};

/** The opening asked ahead is let go of: the guide was left, or it no longer fits. */
export const forgetWarmLive = (): void => {
  const left = warm;
  warm = null;
  if (left !== null) {
    void letGo(left);
  }
};

/**
 * The page goes with an opening asked ahead: core is told in the page's
 * farewell (api.ts `farewell`), once it opened one.
 */
const leaveWarmLive = (): void => {
  const left = warm;
  warm = null;
  if (left === null) {
    return;
  }
  letGoOnce = true;
  const resolved = left.pass();
  if (resolved !== undefined) {
    farewell({ pass: resolved });
    return;
  }
  void (async () => {
    const opened = await left.opened;
    if (opened !== null) {
      farewell({ pass: opened.pass });
    }
  })();
};

/**
 * Asks core ahead for the conversation `request` opens, so that joining
 * it (`joinLive`) doesn't wait for core and ElevenLabs: once, while one
 * asked for the same stands; another one asked for lets the one before go.
 * Spoken only where the browser can join it, and never again once one
 * was let go of (`letGoOnce`).
 */
export const warmLive = (request: OpenRequest, textOnly = false): void => {
  if (
    !textOnly &&
    (typeof RTCPeerConnection === "undefined" ||
      !interviewRecorder().recordable())
  ) {
    return;
  }
  const key = warmKeyOf(request, textOnly);
  if (
    warm !== null &&
    warm.key === key &&
    performance.now() - warm.at < warmMs
  ) {
    return;
  }
  forgetWarmLive();
  if (letGoOnce) {
    return;
  }
  let pass: string | undefined;
  const opened = (async (): Promise<VoiceSessionJoin | null> => {
    try {
      const answer = await openVoice({ ...request, textOnly });
      // A refusal is asked again as the page joins: it may not stand by then.
      if (isRefused(answer)) {
        return null;
      }
      ({ pass } = answer);
      return answer;
    } catch {
      return null;
    }
  })();
  warm = {
    key,
    at: performance.now(),
    opened,
    pass: () => pass,
  };
  // Its code too, as it will be needed.
  warmAgent();
  // The page goes before it is taken: core is told, as the page goes.
  window.addEventListener("pagehide", leaveWarmLive, { once: true });
};

/**
 * The opening asked ahead for `request`, taken: once, while it fits and is
 * fresh; null when there is none. One that doesn't fit, or is too old, is
 * let go of first, even while core is still asked for it, so the one opened
 * instead never finds it held.
 */
const takeWarm = async (
  request: OpenRequest,
  textOnly: boolean
): Promise<VoiceSessionJoin | null> => {
  const found = warm;
  if (found === null) {
    // One let go of a moment ago (the loop stopped and started again): core is told first.
    await lettingGo;
    return null;
  }
  warm = null;
  window.removeEventListener("pagehide", leaveWarmLive);
  if (
    found.key !== warmKeyOf(request, textOnly) ||
    performance.now() - found.at >= warmMs
  ) {
    await letGo(found);
    return null;
  }
  const opened = await found.opened;
  // Taken past its time while core was still asked: opened anew.
  if (opened !== null && performance.now() - found.at >= warmMs) {
    await letGo({ ...found, opened: Promise.resolve(opened) });
    return null;
  }
  return opened;
};

/** How each joined conversation ends once core no longer holds it, by its pass (`voiceLost`). */
const lostBy = new Map<string, () => void>();

/**
 * Core no longer holds the conversation on `pass` (the research lab's
 * renewal was refused): the page ends it, as one that dropped.
 */
export const voiceLost = (pass: string): void => {
  if (warm?.pass() === pass) {
    forgetWarmLive();
  }
  lostBy.get(pass)?.();
};

/**
 * Joins a live conversation for `request`, without sound when `textOnly`:
 * the conversation, or why core opened none; null when core opened one but
 * the page couldn't join it, or the browser has nothing to join it with.
 * Core is told when the page leaves it.
 */
export const joinLive = async (
  request: OpenRequest,
  on: LiveHandlers,
  textOnly: boolean,
  opening: AgentOpening = noOpening
): Promise<Live | Refused | null> => {
  // Spoken it needs WebRTC; typed, only a WebSocket, which every browser has.
  if (!textOnly && typeof RTCPeerConnection === "undefined") {
    return null;
  }
  // Spoken where its recording can't start, none is opened: the recording fails, and the page pauses.
  if (!textOnly && !interviewRecorder().ready()) {
    forgetWarmLive();
    return null;
  }
  // Asked ahead as the guide ended, it is there already; else core is asked now.
  const prepared = await takeWarm(request, textOnly);
  if (!prepared && opening.stillCurrent?.() === false) {
    return null;
  }
  const opened = prepared ?? (await openVoice({ ...request, textOnly }));
  if (isRefused(opened)) {
    return opened;
  }
  const { pass } = opened;
  let told = false;
  const tellClosed = async (): Promise<void> => {
    if (told) {
      return;
    }
    told = true;
    // Not told, core holds nothing open for it: nothing is lost.
    await closeVoice(pass);
  };
  // Renewals start as soon as the token is issued, before the SDK or recorder is ready.
  lostBy.set(pass, () => {
    told = true;
  });
  const live =
    opening.stillCurrent?.() === false
      ? null
      : await joinAgent(opened, on, textOnly, undefined, {
          ...opening,
          stillCurrent: () => !told && opening.stillCurrent?.() !== false,
        });
  if (live === null || told) {
    lostBy.delete(pass);
    await live?.close();
    await tellClosed();
    return null;
  }
  // The page goes (a reload, a closed tab, Back) with the conversation
  // still on: it is ended and core told as the page goes,
  // so the page that comes back isn't told it is open in another window.
  // The loop is told too, as of one that dropped: its clock holds from
  // now, and a page brought back by Back (the back/forward cache) opens
  // it again rather than look joined. Asked by what keeps the interview
  // before its farewell (kept.ts `beforeLeave`), so what the loop keeps
  // of the conversation as it ends (their last words, his line cut off)
  // goes in it; and on the page's own `pagehide` too, where nothing keeps
  // the interview. Once, whichever asks first: then neither asks again.
  let gone = false;
  const listening = new AbortController();
  let unhook: (() => void) | null = null;
  /** Asked no more: the page went, or the conversation was closed. */
  const notAskedAgain = (): void => {
    unhook?.();
    listening.abort();
    lostBy.delete(pass);
  };
  const onPageHide = (): void => {
    if (gone) {
      return;
    }
    gone = true;
    notAskedAgain();
    void live.close();
    // Core is told in the page's farewell, kept alive (api.ts `farewell`).
    if (!told) {
      told = true;
      farewell({ pass });
    }
    on.ended();
  };
  unhook = beforeLeave(onPageHide);
  lostBy.set(pass, () => {
    if (gone) {
      return;
    }
    gone = true;
    // Core let it go already: there is nothing to tell it.
    told = true;
    notAskedAgain();
    void live.close();
    on.ended();
  });
  window.addEventListener("pagehide", onPageHide, {
    once: true,
    signal: listening.signal,
  });
  return {
    ...live,
    close: async () => {
      notAskedAgain();
      await live.close();
      await tellClosed();
    },
  };
};
