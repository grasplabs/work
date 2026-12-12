import { z } from "zod";

import {
  factTags,
  interviewFactSchema,
  interviewLimits,
  interviewLineSchema,
  interviewPhases,
  voiceTags,
} from "./interview-links.ts";
import { interviewLocaleSchema } from "./onboarding.ts";

// What Stephen writes down in an interview, and the checks it goes through
// (`checkedTurn`): a fact whose words weren't said is left out, and why.
// Core's notes step uses it after each answer of a live conversation
// (core's onboarding/voice.ts). Ported from the prototype
// (grasplabs/prototype, packages/grasp: src/lib/interview-turn.ts).

/**
 * What just happened: the interview starts; they answered; they came back
 * after leaving; they shared a file; they stayed quiet after stopping
 * mid-sentence; they answered to lines read back to them; or they came
 * back after agreeing to it all, to add something.
 */
export const interviewEvents = [
  "start",
  "answer",
  "resume",
  "file",
  "nudge",
  "readback",
  "add",
] as const;
export type InterviewEvent = (typeof interviewEvents)[number];

/** What Stephen waits for after his line. */
export const interviewWants = ["answer", "file", "readback", "end"] as const;
export type InterviewWants = (typeof interviewWants)[number];

export type InterviewPhase = (typeof interviewPhases)[number];
export type FactTag = (typeof factTags)[number];
export type VoiceTag = (typeof voiceTags)[number];

/** The most of the conversation a turn sends the models: its last lines. */
export const turnLinesMax = 160;
/** The longest answer the models read; a longer one keeps its start and end (`answerOf`). */
export const turnAnswerMax = 4000;
/** The longest line Stephen says: what his voice takes in one go. */
export const sayMax = 560;
/**
 * One turn: the conversation and what just happened. Core's notes step
 * fills it from a live conversation, without the link it came on (core's
 * `TurnAsked`).
 */
export const interviewTurnRequestSchema = z.strictObject({
  event: z.enum(interviewEvents),
  locale: interviewLocaleSchema,
  /** The conversation so far, oldest first; the last line is what they just said. */
  lines: z
    .array(
      interviewLineSchema.pick({
        from: true,
        text: true,
        typed: true,
        file: true,
      })
    )
    .max(interviewLimits.lines),
  facts: z
    .array(interviewFactSchema.pick({ id: true, tag: true, text: true }))
    .max(interviewLimits.facts),
  phase: z.enum(interviewPhases),
  /** Minutes since they pressed start. */
  minutes: z.number().min(0).max(240),
  /** With `readback`: the facts that were read back, by id. */
  reading: z.array(interviewFactSchema.shape.id).max(60).optional(),
  /** They agreed to the read-back before and are back to add something. */
  adding: z.boolean().default(false),
});
export type InterviewTurnRequest = z.output<typeof interviewTurnRequestSchema>;

/** What Stephen does next. */
export interface StephenTurn {
  /** What he says. Empty when he says nothing: they stopped mid-sentence, or simply agreed. */
  say: string;
  tone: VoiceTag | null;
  phase: InterviewPhase;
  /** What he wrote down from what was just said. */
  facts: {
    tag: FactTag;
    text: string;
    record: string;
    quote: string;
    /** The area of their work it belongs to, when he named one. */
    area?: string;
  }[];
  /** Facts from before that what was just said puts right: a new text, or none to take it out. */
  changes: { id: string; text: string | null; record: string | null }[];
  wants: InterviewWants;
  /** They stopped mid-sentence: he waits for the rest. */
  more: boolean;
  /** They agreed to the lines read back. */
  approved: boolean;
}

const isVoiceTag = (value: unknown): value is VoiceTag =>
  voiceTags.some((tag) => tag === value);

const phaseOf = (value: unknown): InterviewPhase | undefined =>
  interviewPhases.find((phase) => phase === value);

const wantsOf = (value: unknown): InterviewWants | undefined =>
  interviewWants.find((wants) => wants === value);

/** The most characters of the name of an area of their work, as Stephen notes it with a fact. */
export const areaMax = 80;
/** The most characters of a kind of fact told back as it was sent: one it doesn't have is anything. */
const tagMax = 40;

const textOf = (value: unknown, most: number): string =>
  typeof value === "string" ? value.trim().slice(0, most) : "";

/** What stands where the middle of an answer was left out. */
export const leftOut = " […] ";

/**
 * An answer no longer than `most`. A longer one keeps its start and its
 * end, with a mark where the middle was left out: what someone puts right
 * comes last, and must never be the part that is lost.
 */
export const answerOf = (said: string, most = turnAnswerMax): string => {
  const trimmed = said.trim();
  if (trimmed.length <= most) {
    return trimmed;
  }
  const tail = Math.floor(most / 3);
  const head = trimmed.slice(0, most - tail - leftOut.length).trimEnd();
  return `${head}${leftOut}${trimmed.slice(-tail).trimStart()}`;
};

/**
 * Phrases Stephen never says, whatever the model wrote: praise of an
 * answer, filler, and claims to know how someone feels. A sentence with
 * one of them is left out of his line.
 */
const banned = [
  /\bgreat (?:question|answer|point)\b/iu,
  /\b(?:good|excellent|awesome|amazing|perfect|fantastic|wonderful) (?:question|answer|point)\b/iu,
  /\babsolutely\b/iu,
  /\btotally\b/iu,
  /\b(?:super|so|really|very) interesting\b/iu,
  /\bi (?:completely|totally|fully) understand\b/iu,
  /\bno worries\b/iu,
  /\bi know (?:exactly )?how you feel\b/iu,
  /\bas an ai (?:language )?model\b/iu,
  /\b(?:goede|mooie|uitstekende) (?:vraag|antwoord)\b/iu,
  /\bhelemaal goed\b/iu,
  /\bsuper interessant\b/iu,
  /\bik begrijp (?:het )?(?:helemaal|volledig)\b/iu,
  /\b(?:gute|tolle|super) (?:frage|antwort)\b/iu,
  /\b(?:excellente|bonne|très bonne) (?:question|réponse)\b/iu,
  /\b(?:buena|excelente|gran) (?:pregunta|respuesta)\b/iu,
];

const sentenceEnd = /(?<=[.?!…])\s+/u;
const spaces = /\s+/gu;

const sentencesOf = (line: string): string[] =>
  line.trim().split(sentenceEnd).filter(Boolean);

/** The words a question starts with, in the languages he speaks. */
const asks = [
  "what|where|who|whom|whose|how|why|when|which",
  "wat|waar|waarom|waarmee|waarin|waarvoor|waarop|waardoor|waarna|waarvan|waarheen|wie|hoe|hoeveel|wanneer|welke?",
  "was|wo|wohin|woher|womit|wofür|wozu|wer|wem|wen|warum|wann|wieviele?|welche[rsmn]?",
  "que|quoi|où|qui|comment|pourquoi|quand|combien|quel(?:le)?s?",
  "qué|dónde|quién(?:es)?|cómo|cuándo|cuál(?:es)?|por qué|cuánt[oa]s?",
].join("|");

/**
 * Two questions joined into one sentence, as in "Who sends it back, and
 * why?": a question word, then a comma, "and", and a question word once
 * more, perhaps after a few words that lead in. Someone answers the
 * second, and the first is lost.
 */
const joined = new RegExp(
  String.raw`^(?<asked>(?:[^?,:]*[,:] )?¿?(?:${asks})(?=[\s,?'’])[^?]*?), (?:and|en|und|et|y) ¿?(?:${asks})(?=[\s,?'’])[^?]*?(?<mark>\s?\?)$`,
  "iu"
);

/**
 * A line of Stephen's as he may say it: without a sentence that praises
 * or fills, with only its first question (one question a turn), and no
 * longer than his voice takes in one go.
 */
export const asStephenSays = (line: string): string => {
  const kept: string[] = [];
  for (const sentence of sentencesOf(line.replaceAll(spaces, " "))) {
    if (banned.some((phrase) => phrase.test(sentence))) {
      continue;
    }
    const question = sentence.endsWith("?");
    kept.push(
      question ? sentence.replace(joined, "$<asked>$<mark>") : sentence
    );
    // What comes after his question isn't said: he asks, and then he stops.
    if (question) {
      break;
    }
  }
  let said = kept.join(" ");
  while (said.length > sayMax && kept.length > 1) {
    kept.shift();
    said = kept.join(" ");
  }
  return said.slice(0, sayMax);
};

/** What the model that writes down what was said is told last. */
export const onlyNotes =
  "Answer only with what you write down from what they just said: the facts, and the changes to facts from before. Your line is said separately; when they said nothing new about the work, both are empty.";

/**
 * What the model that writes down what was said answers: the facts, and
 * the changes to facts from before. Checked loosely here, and every fact
 * again against what was said (`checkedTurn`).
 */
export const notesSchema = z.object({
  facts: z.array(
    z.object({
      tag: z.string(),
      text: z.string(),
      record: z.string(),
      quote: z.string(),
      // An agent may send none as null: the fact stands without an area.
      area: z.string().nullish(),
    })
  ),
  changes: z.array(
    z.object({ id: z.string(), text: z.string(), record: z.string() })
  ),
});

const quoteMarks = /[‘’`´]/gu;
const doubleMarks = /[“”„«»]/gu;
const ends = /^[\s.,;:!?"'…-]+|[\s.,;:!?"'…-]+$/gu;

/** Words as they are compared: small letters, plain quote marks, one space, no punctuation at the ends. */
const plainWords = (said: string): string =>
  said
    .toLowerCase()
    .replaceAll(quoteMarks, "'")
    .replaceAll(doubleMarks, '"')
    .replaceAll(spaces, " ")
    .replaceAll(ends, "");

/** Whether the words a fact is said to come from stand in the answer. Two letters are no words to stand on. */
const saidIn = (answer: string, quote: string): boolean => {
  const wanted = plainWords(quote);
  return wanted.length >= 3 && plainWords(answer).includes(wanted);
};

/**
 * Everything that is no letter or digit, but for the point or comma inside
 * a number: "2,5" is not 25.
 */
const notLetters = /(?<!\p{N})[.,]|[.,](?!\p{N})|[^\p{L}\p{N}.,]+/gu;

/**
 * A sound speech recognition writes for a pause to think, in the
 * languages of the interview ("uh", "uhm", "ehm", "euh", "äh", "hmm"): no
 * word of theirs. Never "um" or "er", which are words in German.
 */
const filler = /^(?:u+h+m*|u{2,}m*|e+h+m*|e+u+h+|ä+h+m*|h+m{2,}|m{2,})$/u;

/** The words of a spoken text as they are compared: no punctuation, no sounds for a pause. */
const heardWords = (said: string): string[] =>
  plainWords(said)
    .split(" ")
    .map((word) => word.replaceAll(notLetters, ""))
    .filter((word) => word !== "" && !filler.test(word));

/**
 * Whether a quote was said in an answer given out loud. Speech recognition
 * writes a word as two ("exact on line"), with or without a hyphen
 * ("e-mail"), puts in commas and full stops nobody said, and writes the
 * sounds of a pause ("een, uh, Excel-bestand"), while the model that quotes
 * it writes it as it should be. So the two are compared with everything
 * left out that is no letter or digit, and without those sounds: the
 * quote's letters must stand in the answer, in a row. Nothing looser: a
 * rule that lets one word differ also lets "delete" stand for "open" and
 * 40 for 14.
 */
const heardIn = (answer: string, quote: string): boolean => {
  const wanted = heardWords(quote).join("");
  return wanted.length >= 3 && heardWords(answer).join("").includes(wanted);
};

/** The words someone says again as they pick up where they broke off: "van de, de, ja, hoe zeg je dat, van de, de definities". */
const restartWords = 3;
/** The most words from where they broke off to where they picked up again. */
const restartGapMost = 16;
// Between two runs of the same words, allow only a pause to find a word.
// A correction can change the speaker, the amount or the whole meaning,
// even without a word like "not". Unknown phrases stay in the quote.
const hesitation =
  /^(?:how do you (?:call|say) (?:it|that)|(?:ja )?hoe (?:zeg|noem) je (?:dat|het)|wie (?:sagt|nennt) man das|cómo se (?:dice|llama)|comment (?:dire|on dit))$/u;

/** How many times one quote may leave out where someone broke off. */
const restartsMost = 2;

/**
 * Whether a quote was said in an answer given out loud, but for where they
 * broke off and started again: someone says "the definitions of, of, how
 * do you say it, of the definitions of the apps", and the model quotes
 * "the definitions of the apps". Every word of the quote stands in the
 * answer, in order, and a stretch of the answer is skipped only where
 * they picked up again by saying at least the same three words once more
 * (`restartWords`), directly or after a hesitation. One conversation
 * spent a minute on one such quote, left out 78 times (2026-12-11).
 */
const restartedIn = (answer: string, quote: string): boolean => {
  const said = heardWords(answer);
  const wanted = heardWords(quote);
  if (wanted.join("").length < 3) {
    return false;
  }
  const repeats = (at: number, from: number, to: number): boolean => {
    // Match the whole repeated phrase, even when it is longer than
    // three words. Everything else in the gap must be a hesitation.
    const gap = to - from;
    let repeated = 0;
    while (
      repeated < Math.min(at, gap) &&
      said[from - repeated - 1] === said[to - repeated - 1]
    ) {
      repeated += 1;
    }
    return (
      repeated >= restartWords &&
      (repeated === gap ||
        hesitation.test(said.slice(from, to - repeated).join(" ")))
    );
  };
  // Where a match was tried and failed: each is tried once, however long the answer.
  const failed = new Set<number>();
  const matches = (at: number, from: number, restarts: number): boolean => {
    if (at === wanted.length) {
      return true;
    }
    const key = (at * (said.length + 1) + from) * (restartsMost + 1) + restarts;
    if (failed.has(key)) {
      return false;
    }
    if (
      from < said.length &&
      said[from] === wanted[at] &&
      matches(at + 1, from + 1, restarts)
    ) {
      return true;
    }
    if (restarts < restartsMost && at >= restartWords) {
      const last = Math.min(said.length - 1, from + restartGapMost);
      for (let to = from + 1; to <= last; to += 1) {
        if (
          said[to] === wanted[at] &&
          repeats(at, from, to) &&
          matches(at + 1, to + 1, restarts + 1)
        ) {
          return true;
        }
      }
    }
    failed.add(key);
    return false;
  };
  return said.some((word, from) => word === wanted[0] && matches(0, from, 0));
};

const looseObject = z.record(z.string(), z.unknown());

/** Where a quote stands in what was said, whatever its capitals; none when the words aren't there. */
export const spanOf = (
  said: string,
  quote: string
): [number, number] | null => {
  const wanted = quote.trim();
  if (wanted === "") {
    return null;
  }
  const at = said.toLowerCase().indexOf(wanted.toLowerCase());
  return at === -1 ? null : [at, at + wanted.length];
};

/** A piece of someone's line: what Stephen marked, with its tag, or what he didn't. */
export interface MarkedPiece {
  text: string;
  tag: FactTag | null;
}

/**
 * Someone's line in pieces, with what Stephen marked in it: each mark at
 * the words it quotes. A mark whose words aren't there is left out, and so
 * is one inside or across a mark already taken: one mark per word.
 */
export const markedPieces = (
  said: string,
  marks: readonly { quote: string; tag: FactTag }[] = []
): MarkedPiece[] => {
  const spans = marks
    .flatMap(({ quote, tag }) => {
      const span = spanOf(said, quote);
      return span === null ? [] : [{ from: span[0], to: span[1], tag }];
    })
    .toSorted((a, b) => a.from - b.from || b.to - a.to);
  const pieces: MarkedPiece[] = [];
  let at = 0;
  for (const span of spans) {
    if (span.from < at) {
      continue;
    }
    if (span.from > at) {
      pieces.push({ text: said.slice(at, span.from), tag: null });
    }
    pieces.push({ text: said.slice(span.from, span.to), tag: span.tag });
    at = span.to;
  }
  if (at < said.length) {
    pieces.push({ text: said.slice(at), tag: null });
  }
  return pieces;
};

const asRecord = (value: unknown): Record<string, unknown> =>
  looseObject.safeParse(value).data ?? {};

const listOf = (value: unknown): unknown[] =>
  Array.isArray(value) ? value : [];

/** One answer of the person's, as a turn is checked against it. */
export interface SaidAnswer {
  text: string;
  /** Typed, not heard: its words stand as they wrote them. */
  typed?: boolean;
}

/** How many of the person's last answers a fact's words may come from. */
export const quoteAnswers = 3;

/**
 * Why a fact the model wrote was left out of a turn, one reason each: a
 * kind he doesn't have, no words to read back, no quote of theirs, or a
 * quote that isn't in their last answers as they said them.
 */
export type LeftOutWhy = "unknownTag" | "noText" | "noQuote" | "notSaid";

/**
 * A fact left out of a turn, as the agent that wrote it is told back
 * (the web app's interview/notes.ts `toldBack`): its kind and its text as
 * it sent them, and why, so it never sends the same again. Told to that
 * agent only, never kept.
 */
export interface LeftOutFact {
  why: LeftOutWhy;
  tag: string;
  text: string;
}

/** What a turn is checked against. */
export interface TurnSaid {
  /**
   * The person's answers, oldest first; the last is what they just said.
   * A fact's words may come from any of the last three (`quoteAnswers`):
   * when they talked on, what the answer before held was not written down
   * yet, and comes with this turn.
   */
  answers: readonly SaidAnswer[];
  /** The ids of the facts so far. */
  known: readonly string[];
  /** The part the interview was in, which it stays in when the model names none. */
  phase: InterviewPhase;
}

/**
 * What the models gave back, checked against what was said, with the
 * facts that were left out and why. His line as he may say it, a tone he has,
 * and only facts whose words are really in what they said: nothing is
 * written down that the person didn't say. A typed answer holds the words
 * as they stand, but for capitals, quote marks and spaces; a spoken one is
 * as speech recognition heard it, so its spaces, hyphens, punctuation and
 * sounds for a pause do not count (`heardIn`), nor where they broke off and
 * started again (`restartedIn`). The one fact that needs no words is the
 * example they shared without saying anything.
 */
export const checkedTurn = (
  value: unknown,
  { answers, known, phase }: TurnSaid
): { turn: StephenTurn; left: LeftOutFact[] } => {
  const body = asRecord(value);
  const more = body.more === true;
  const answer = answers.at(-1)?.text ?? "";
  const recent = answers.slice(-quoteAnswers);
  const said = (quote: string): boolean =>
    recent.some(
      ({ text, typed }) =>
        saidIn(text, quote) ||
        (typed !== true && (heardIn(text, quote) || restartedIn(text, quote)))
    );
  const left: LeftOutFact[] = [];
  const facts: StephenTurn["facts"] = [];
  for (const each of more ? [] : listOf(body.facts)) {
    const fact = asRecord(each);
    const tag = factTags.find((known_) => known_ === fact.tag);
    const text = textOf(fact.text, interviewLimits.fact);
    const quote = textOf(fact.quote, interviewLimits.fact);
    const area = textOf(fact.area, areaMax);
    const shared = tag === "case" && answer.trim() === "";
    const leave = (why: LeftOutWhy): void => {
      left.push({ why, tag: textOf(fact.tag, tagMax), text });
    };
    if (tag === undefined) {
      leave("unknownTag");
    } else if (text === "") {
      leave("noText");
    } else if (said(quote) || shared) {
      facts.push({
        tag,
        text,
        record: textOf(fact.record, interviewLimits.fact) || text,
        // Marked in the last answer only where it stands letter for letter.
        quote: spanOf(answer, quote) === null ? "" : quote,
        ...(area === "" ? {} : { area }),
      });
    } else {
      leave(quote === "" ? "noQuote" : "notSaid");
    }
  }
  return {
    turn: {
      say: more ? "" : asStephenSays(textOf(body.say, 2000)),
      tone: isVoiceTag(body.tone) ? body.tone : null,
      phase: phaseOf(body.phase) ?? phase,
      facts,
      changes: listOf(body.changes).flatMap((each) => {
        const change = asRecord(each);
        const id = textOf(change.id, 20);
        if (!known.includes(id)) {
          return [];
        }
        const text = textOf(change.text, interviewLimits.fact);
        return [
          {
            id,
            text: text === "" ? null : text,
            record:
              text === ""
                ? null
                : textOf(change.record, interviewLimits.fact) || text,
          },
        ];
      }),
      wants: wantsOf(body.wants) ?? "answer",
      more,
      approved: body.approved === true,
    },
    left,
  };
};

const ending = /^[a-z0-9]{1,5}$/iu;
const wordMarks = /[_-]+/gu;

/**
 * What a shared file is called when it is spoken of: its name without the
 * ending that says what kind of file it is, and with the marks people put
 * between words read as spaces. "workflow.pdf" is "workflow". Nobody says
 * "dot pdf" out loud, so the interviewer never sees the ending.
 */
export const fileCalled = (name: string): string => {
  const trimmed = name.trim();
  const dot = trimmed.lastIndexOf(".");
  const stem =
    dot > 0 && ending.test(trimmed.slice(dot + 1))
      ? trimmed.slice(0, dot)
      : trimmed;
  const spoken = stem.replaceAll(wordMarks, " ").replaceAll(spaces, " ").trim();
  return spoken === "" ? trimmed : spoken;
};
