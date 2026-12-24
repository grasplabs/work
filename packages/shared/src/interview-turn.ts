import { z } from "zod";

import { factTags, interviewLimits } from "./interview-links.ts";
import type { interviewPhases, voiceTags } from "./interview-links.ts";

// What Stephen writes down in an interview, and the check it goes through
// (`checkedTurn`): a fact whose words weren't said is left out, and why.
// The interview's page checks with it what the agent noted (the web app's
// interview/notes.ts). How Stephen speaks is the ElevenLabs agent's own
// prompt.

/** What Stephen waits for after his line. */
export type InterviewWants = "answer" | "file" | "readback" | "end";

export type InterviewPhase = (typeof interviewPhases)[number];
export type FactTag = (typeof factTags)[number];
export type VoiceTag = (typeof voiceTags)[number];

/** The longest answer someone may type. */
export const turnAnswerMax = 4000;

/** What he wrote down from what was just said. */
export interface StephenTurn {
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
}

/** The most characters of the name of an area of their work, as Stephen notes it with a fact. */
const areaMax = 80;
/** The most characters of a kind of fact told back as it was sent: one it doesn't have is anything. */
const tagMax = 40;

const textOf = (value: string, most: number): string =>
  value.trim().slice(0, most);

const spaces = /\s+/gu;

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

/** One answer of the person's, as a turn is checked against it. */
export interface SaidAnswer {
  text: string;
  /** Typed, not heard: its words stand as they wrote them. */
  typed?: boolean;
}

/** How many of the person's last answers a fact's words may come from. */
export const quoteAnswers = 3;

/**
 * Why a fact the model wrote was left out, one reason each: a
 * kind he doesn't have, no words to read back, no quote of theirs, or a
 * quote that isn't in their last answers as they said them.
 */
export type LeftOutWhy = "unknownTag" | "noText" | "noQuote" | "notSaid";

/**
 * A fact left out, as the agent that wrote it is told back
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
}

/**
 * What the agent noted, checked against what was said, with the facts
 * that were left out and why. Only facts whose words are really in what
 * they said: nothing is written down that the person didn't say. A typed
 * answer holds the words as they stand, but for capitals, quote marks and
 * spaces; a spoken one is as speech recognition heard it, so its spaces,
 * hyphens, punctuation and sounds for a pause do not count (`heardIn`),
 * nor where they broke off and started again (`restartedIn`).
 */
export const checkedTurn = (
  noted: z.output<typeof notesSchema>,
  { answers, known }: TurnSaid
): { turn: StephenTurn; left: LeftOutFact[] } => {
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
  for (const fact of noted.facts) {
    const tag = factTags.find((known_) => known_ === fact.tag);
    const text = textOf(fact.text, interviewLimits.fact);
    const quote = textOf(fact.quote, interviewLimits.fact);
    const area = textOf(fact.area ?? "", areaMax);
    const leave = (why: LeftOutWhy): void => {
      left.push({ why, tag: textOf(fact.tag, tagMax), text });
    };
    if (tag === undefined) {
      leave("unknownTag");
    } else if (text === "") {
      leave("noText");
    } else if (said(quote)) {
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
  const changes = noted.changes.flatMap((change) => {
    const id = textOf(change.id, 20);
    if (!known.includes(id)) {
      return [];
    }
    const text = textOf(change.text, interviewLimits.fact);
    const record = textOf(change.record, interviewLimits.fact) || text;
    return [
      text === "" ? { id, text: null, record: null } : { id, text, record },
    ];
  });
  return { turn: { facts, changes }, left };
};
