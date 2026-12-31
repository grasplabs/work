import { z } from "zod";

import { interviewLimits } from "./interview-links.ts";
import type { InterviewFact, InterviewProgress } from "./interview-links.ts";

// What came out of someone's interview, on cards they go through at its
// end. A card is one thing that takes time or annoys, so any of them can be
// the answer to "which one annoys you most?". Everything they said about it
// is on that one card, in their own sentences and nothing else; what they
// came back to most comes first. Never more than five: the rest stays in
// the transcript. A model puts them together (core's
// onboarding/interview-cards.ts), and picks sentences by their number, so a
// card can't hold one that was never said; without one, `cardsFromFacts`
// makes them from what Stephen wrote down.

export const cardLimits = { cards: 5, said: 8, title: 90 } as const;

/** One card. */
export interface InterviewCard {
  /** What takes time or annoys, in plain words, in their language, naming nobody. */
  title: string;
  /** What they said about it, as said, the most telling first. */
  said: string[];
  /** The facts it stands for, by id: what they change on it changes in those. */
  facts: string[];
}

type Held = Pick<InterviewProgress, "lines" | "facts">;

/** How the record says a card annoys them most: before its title, in English as every record. */
const annoysMost = "Most annoying — ";

/** What is kept of the card that annoys them most: a wish of theirs, in their words (`text`) and the record's. */
export const annoyance = (
  title: string,
  text: string
): Pick<InterviewFact, "tag" | "text" | "record"> => ({
  tag: "wish",
  text: text.slice(0, interviewLimits.fact).trim(),
  record: `${annoysMost}${title}`.slice(0, interviewLimits.fact).trim(),
});

/** Whether `fact` is what is kept of the card that annoyed them most (`annoyance`). */
export const isAnnoyance = ({
  tag,
  record,
}: Pick<InterviewFact, "tag" | "record">): boolean =>
  tag === "wish" && record.startsWith(annoysMost);

/** What Stephen wrote down that still stands. */
export const factsStanding = (facts: Held["facts"]): InterviewFact[] =>
  facts.filter((fact) => fact.out !== true && !isAnnoyance(fact));

const sentenceEnds = /(?<=[.!?…])\s+(?=\S)/u;

/** What they said, a sentence at a time, in order: none of a line they removed. */
export const sentencesSaid = (
  lines: Held["lines"]
): { line: number; text: string }[] =>
  lines.flatMap(({ from, text, removed }, line) =>
    from === "person" && removed !== true
      ? text
          .split(sentenceEnds)
          .map((sentence) => ({ line, text: sentence.trim() }))
          .filter((sentence) => sentence.text !== "")
      : []
  );

/** What a model answers: each card with its sentences by their number, from 1. */
export const pickedCardsSchema = z.strictObject({
  cards: z.array(
    z.strictObject({
      title: z.string(),
      sentences: z.array(z.int()),
      facts: z.array(z.string()),
    })
  ),
});
export type PickedCards = z.output<typeof pickedCardsSchema>;

/** Most said about first. */
const byMost = (cards: InterviewCard[]): InterviewCard[] =>
  cards
    .toSorted((one, other) => other.said.length - one.said.length)
    .slice(0, cardLimits.cards);

/**
 * The cards a model picked, as they may be shown: a sentence and a fact on
 * the first card that has it alone, none that isn't there, and no card
 * without a title or a sentence.
 */
export const cardsPicked = (
  { cards }: PickedCards,
  { lines, facts }: Held
): InterviewCard[] => {
  const sentences = sentencesSaid(lines);
  const free = new Set(factsStanding(facts).map(({ id }) => id));
  const taken = new Set<string>();
  return byMost(
    cards.flatMap(({ title, sentences: numbers, facts: ids }) => {
      const name = title.trim().replace(/[.…]+$/u, "");
      if (name === "" || name.length > cardLimits.title) {
        return [];
      }
      const said: string[] = [];
      for (const number of numbers) {
        const text = sentences[number - 1]?.text;
        if (
          text !== undefined &&
          !taken.has(text) &&
          said.length < cardLimits.said
        ) {
          taken.add(text);
          said.push(text);
        }
      }
      if (said.length === 0) {
        return [];
      }
      return [
        { title: name, said, facts: ids.filter((id) => free.delete(id)) },
      ];
    })
  );
};

/** The kinds of fact that take time or annoy, the most telling first. */
const telling = ["wait", "workaround", "exception", "handoff", "task"] as const;

/** The words of `text` that carry what it says: the short ones between them don't count. */
export const wordsIn = (text: string): Set<string> =>
  new Set(text.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu));

/**
 * The cards when no model put them together: one for each thing Stephen
 * wrote down that takes time or annoys, with the sentence of theirs that
 * has most of its words, if any has.
 */
export const cardsFromFacts = ({ lines, facts }: Held): InterviewCard[] => {
  const standing = factsStanding(facts);
  const told = telling.flatMap((tag) =>
    standing.filter((fact) => fact.tag === tag)
  );
  const left = sentencesSaid(lines);
  return (told.length === 0 ? standing : told)
    .filter(({ tag }) => tag !== "who")
    .slice(0, cardLimits.cards)
    .map(({ id, text }) => {
      const words = wordsIn(text);
      const shared = left.map(
        (sentence) =>
          [...wordsIn(sentence.text)].filter((word) => words.has(word)).length
      );
      const most = Math.max(0, ...shared);
      const said = most === 0 ? [] : left.splice(shared.indexOf(most), 1);
      return {
        title: text.replace(/[.…]+$/u, ""),
        said: said.map((sentence) => sentence.text),
        facts: [id],
      };
    });
};
