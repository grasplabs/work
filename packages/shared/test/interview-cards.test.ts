import { describe, expect, it } from "vite-plus/test";

import {
  annoyance,
  cardLimits,
  cardsFromFacts,
  cardsPicked,
  factsStanding,
  isAnnoyance,
  sentencesSaid,
} from "../src/interview-cards.ts";
import type { InterviewFact, InterviewLine } from "../src/interview-links.ts";

// What may stand on the cards at the end of an interview
// (src/interview-cards.ts): only what they said, each thing once, five at
// most. Pure logic, so tested on its own.

const person = (text: string, removed = false): InterviewLine => ({
  from: "person",
  text,
  ...(removed ? { removed: true } : {}),
});

const lines: InterviewLine[] = [
  { from: "stephen", text: "What takes the most time? Tell me." },
  person("Waiting for the buyer. I mail him and nothing comes back!"),
  person("My own list, by hand.", true),
  person("The buyer again, every Friday"),
];

const fact = (
  id: string,
  tag: InterviewFact["tag"],
  text: string
): InterviewFact => ({ id, tag, text, record: text });

const facts = [
  fact("f1", "wait", "The buyer answers late."),
  fact("f2", "system", "You work in Exact."),
  { ...fact("f3", "wait", "The bank is slow."), out: true as const },
];

describe(sentencesSaid, () => {
  it("takes their sentences alone, one by one, and none of a line they removed", () => {
    expect(sentencesSaid(lines)).toStrictEqual([
      { line: 1, text: "Waiting for the buyer." },
      { line: 1, text: "I mail him and nothing comes back!" },
      { line: 3, text: "The buyer again, every Friday" },
    ]);
  });
});

describe(cardsPicked, () => {
  it("puts what they came back to most first, each sentence and fact on one card, and drops what isn't there", () => {
    const cards = cardsPicked(
      {
        cards: [
          { title: " ", sentences: [1], facts: ["f1"] },
          {
            title: "a".repeat(cardLimits.title + 1),
            sentences: [3],
            facts: ["f2"],
          },
          { title: "Mailing twice", sentences: [2, 99, 0], facts: ["f2"] },
          {
            title: "Waiting for the buyer.",
            sentences: [1, 3, 2, 1],
            facts: ["f1", "f2", "f3", "made up"],
          },
          { title: "Never said", sentences: [42], facts: [] },
          { title: " ", sentences: [], facts: [] },
        ],
      },
      { lines, facts }
    );

    expect(cards).toStrictEqual([
      {
        title: "Waiting for the buyer",
        said: ["Waiting for the buyer.", "The buyer again, every Friday"],
        facts: ["f1"],
      },
      {
        title: "Mailing twice",
        said: ["I mail him and nothing comes back!"],
        facts: ["f2"],
      },
    ]);
  });

  it("shows five at most, however many a long talk gives", () => {
    const many = Array.from({ length: 20 }, (_, at) => at + 1);
    const cards = cardsPicked(
      {
        cards: many.map((nth) => ({
          title: `Thing ${nth}`,
          sentences: [nth],
          facts: [],
        })),
      },
      { lines: many.map((nth) => person(`Sentence ${nth}.`)), facts: [] }
    );

    expect(cards).toHaveLength(cardLimits.cards);
  });
});

describe(cardsFromFacts, () => {
  it("makes a card of what takes time, with the sentence that is about it, and none of what they left out", () => {
    expect(cardsFromFacts({ lines, facts })).toStrictEqual([
      {
        title: "The buyer answers late",
        said: ["Waiting for the buyer."],
        facts: ["f1"],
      },
    ]);
  });
});

describe(annoyance, () => {
  it("is known again as what annoys them most, and is no note of the talk", () => {
    const picked: InterviewFact = {
      id: "f4",
      ...annoyance("Wachten op de inkoper", "Hier erger ik me aan"),
    };

    expect({
      known: isAnnoyance(picked),
      ownWish: isAnnoyance(fact("f5", "wish", "Less mail.")),
      standing: factsStanding([...facts, picked]).map(({ id }) => id),
    }).toStrictEqual({ known: true, ownWish: false, standing: ["f1", "f2"] });
  });
});
