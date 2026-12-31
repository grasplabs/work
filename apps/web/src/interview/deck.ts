import {
  annoyance,
  cardLimits,
  cardsFromFacts,
  factsStanding,
  isAnnoyance,
  sentencesSaid,
  wordsIn,
} from "@grasp-os/shared/interview-cards";
import type { InterviewCard } from "@grasp-os/shared/interview-cards";
import { interviewLimits, nextFactId } from "@grasp-os/shared/interview-links";
import type {
  InterviewFact,
  InterviewProgress,
} from "@grasp-os/shared/interview-links";
import type { Feeling } from "@grasp-os/souls/draw";
import { useSyncExternalStore } from "react";

import { withTimeout } from "../core/core.ts";
import { interviewCards, isRefused } from "./api.ts";
import { keepNow, keptSoFar, progressNow, update } from "./kept.ts";

// The cards at the end of the talk (cards.tsx): what they said, a card for
// each thing that takes time or annoys (`@grasp-os/shared/interview-cards`),
// which they go through one by one, and then the one that annoys them most.
// What they do with a card is done to the facts it stands for, so what they
// leave out or put right is never agreed to as it was. The cards themselves
// are this page's alone.

/** Where a card is: not seen yet, before them now, right, or left out. */
type CardPlace = "waits" | "now" | "kept" | "out";

export interface DeckCard extends InterviewCard {
  place: CardPlace;
  /** Its title is theirs: they put it right. */
  named: boolean;
  /** What stood written down of it as they said it was right; null until they do. */
  agreedTo: string | null;
  /** What Stephen feels at it, whose light it has. */
  feels: Feeling;
}

export interface Deck {
  cards: DeckCard[];
  /** The one that annoys them most, by its place; "none" of them; null until they say. */
  mine: number | "none" | null;
}

/** He takes each card in his own way, no two alike. */
const takes: readonly Feeling[] = [
  "angry",
  "surprised",
  "curious",
  "unsure",
  "sad",
];

/** Once a model takes longer than this, the cards come from what he wrote down, in ms. */
const longestWait = 14_000;
/** What they said hangs beside him at least this long before the first card draws it in, in ms. */
const shortestWait = 2000;

let deck: Deck | null = null;
/** What they did with the cards of the interview begun at `begun`, for the next time they are made. */
let last: { begun: number | null; cards: DeckCard[] } = {
  begun: null,
  cards: [],
};
/** What the deck was made of: another interview, or more said since, asks for another. */
let madeOf = "";
const listeners = new Set<() => void>();
const show = (next: Deck | null): void => {
  deck = next;
  if (next !== null) {
    last = { begun: progressNow().startedAt, cards: next.cards };
  }
  for (const tell of listeners) {
    tell();
  }
};
const deckNow = (): Deck | null => deck;

/** The cards; null until they are there. */
export const useDeck = (): Deck | null =>
  useSyncExternalStore((tell) => {
    listeners.add(tell);
    return () => {
      listeners.delete(tell);
    };
  }, deckNow);

/** The first card not seen yet comes before them. */
const dealt = (cards: DeckCard[]): DeckCard[] => {
  const next = cards.findIndex(({ place }) => place === "waits");
  return cards.map((card, at) =>
    at === next ? { ...card, place: "now" } : card
  );
};

/** What is written down of the facts of a card, as it stands now. */
const writtenOf = (ids: string[]): string =>
  JSON.stringify(
    factsStanding(progressNow().facts)
      .filter(({ id }) => ids.includes(id))
      .map(({ id, text }) => [id, text])
  );

const both = (one: string[], other: string[]): string[] => [
  ...new Set([...one, ...other]),
];

/** A card before it lies there: one that lay there before keeps its light. */
type Dealt = Omit<DeckCard, "feels"> & Partial<Pick<DeckCard, "feels">>;

/** `card` made anew, where they said yes to `was` before: it is still right, unless there is more to it now. */
const again = (
  card: InterviewCard,
  was: DeckCard,
  said: Set<string>
): Dealt => {
  const rewritten = writtenOf(was.facts) !== was.agreedTo;
  const more = card.said.some((sentence) => !was.said.includes(sentence));
  const same = !rewritten && !more;
  return {
    title: same || (was.named && !rewritten) ? was.title : card.title,
    said: both(
      was.said.filter((sentence) => said.has(sentence)),
      card.said
    ).slice(0, cardLimits.said),
    facts: both(was.facts, card.facts),
    feels: was.feels,
    named: was.named && !rewritten,
    place: same ? "kept" : "waits",
    agreedTo: same ? was.agreedTo : null,
  };
};

/**
 * `cards`, made after they said more, with what they did before: a card
 * they left out stays out, and one that was right isn't asked again.
 */
const carriedOn = (cards: InterviewCard[], before: DeckCard[]): Dealt[] => {
  const said = new Set(
    sentencesSaid(progressNow().lines).map(({ text }) => text)
  );
  const out = new Set(
    before.flatMap((card) => (card.place === "out" ? card.said : []))
  );
  const kept = new Set(before.filter(({ place }) => place === "kept"));
  const next = cards.flatMap((made): Dealt[] => {
    const card = {
      ...made,
      said: made.said.filter((sentence) => !out.has(sentence)),
    };
    if (made.said.length > 0 && card.said.length === 0) {
      return [];
    }
    const was = [...kept].find(
      (one) =>
        one.said.some((sentence) => card.said.includes(sentence)) ||
        one.facts.some((id) => card.facts.includes(id))
    );
    if (was === undefined) {
      return [{ ...card, named: false, place: "waits", agreedTo: null }];
    }
    kept.delete(was);
    return [again(card, was, said)];
  });
  const still = [...kept].filter(
    (card) =>
      card.said.some((sentence) => said.has(sentence)) &&
      writtenOf(card.facts) === card.agreedTo
  );
  return [...next, ...still].slice(0, cardLimits.cards);
};

const deckOf = (made: InterviewCard[], before: DeckCard[]): Deck => {
  const cards = carriedOn(made, before);
  const free = takes.filter(
    (feeling) => !cards.some(({ feels }) => feels === feeling)
  );
  return {
    cards: dealt(
      cards.map((card) => ({
        ...card,
        feels: card.feels ?? free.shift() ?? "curious",
      }))
    ),
    mine: null,
  };
};

/** The cards core's model makes from what it keeps: first it keeps all they said. */
const askCards = async () => {
  await keptSoFar();
  return await interviewCards();
};

/** The cards core's model made, or, without them soon, those from what he wrote down. */
const cardsMade = async (): Promise<InterviewCard[]> => {
  try {
    const answer = await withTimeout(askCards(), longestWait);
    if (!isRefused(answer) && answer.length > 0) {
      return answer;
    }
  } catch {
    // It takes too long: they don't wait for it.
  }
  return cardsFromFacts(progressNow());
};

/** Has the cards made of what they said so far; the ones there stay when nothing was said since. */
export const makeDeck = async (): Promise<void> => {
  const { lines, startedAt } = progressNow();
  const of = JSON.stringify([
    startedAt,
    lines.filter(({ from }) => from === "person").length,
  ]);
  if (of === madeOf) {
    return;
  }
  madeOf = of;
  show(null);
  const since = performance.now();
  const cards = await cardsMade();
  window.setTimeout(
    () => {
      if (madeOf === of) {
        show(deckOf(cards, last.begun === startedAt ? last.cards : []));
      }
    },
    Math.max(0, shortestWait - (performance.now() - since))
  );
};

const nowAt = (cards: DeckCard[]): number =>
  cards.findIndex(({ place }) => place === "now");

/** The card before them is done with, and the next one comes. */
const settle = (place: "kept" | "out"): void => {
  if (deck === null) {
    return;
  }
  const at = nowAt(deck.cards);
  show({
    ...deck,
    cards: dealt(
      deck.cards.map((card, each) =>
        each === at ? { ...card, place, agreedTo: writtenOf(card.facts) } : card
      )
    ),
  });
};

/** `facts` with `changed` told each of the ones a card stands for. */
const withFacts = (
  { facts: all, ...progress }: InterviewProgress,
  ids: string[],
  changed: (fact: InterviewFact) => InterviewFact
): InterviewProgress => ({
  ...progress,
  facts: all.map((fact) =>
    ids.includes(fact.id) && fact.out !== true ? changed(fact) : fact
  ),
});

const takenOut = ({
  agreed: _agreed,
  ...fact
}: InterviewFact): InterviewFact => ({
  ...fact,
  out: true,
});

/** The card is right. */
export const keepCard = (): void => {
  settle("kept");
};

/** They leave the card out, and with it what it stands for. */
export const leaveCardOut = (): void => {
  const card = deck?.cards[nowAt(deck.cards)];
  if (card === undefined) {
    return;
  }
  update((progress) => withFacts(progress, card.facts, takenOut));
  keepNow();
  settle("out");
};

/**
 * They put the card's title right, from `was` to `title`. What he wrote down
 * with a word they took away no longer holds for this card: the first of
 * those says what they wrote, the others are no longer on it, and stand
 * among the rest of what he noted (`notesBeside`). Where none has such a
 * word, their words are written down beside them.
 */
export const putRight = (
  progress: InterviewProgress,
  { title: was, facts }: Pick<InterviewCard, "title" | "facts">,
  title: string
): { progress: InterviewProgress; facts: string[] } => {
  const now = wordsIn(title);
  const gone = [...wordsIn(was)].filter((word) => !now.has(word));
  const stale = progress.facts
    .filter(({ id, text, out }) => {
      const words = wordsIn(text);
      return (
        out !== true &&
        facts.includes(id) &&
        gone.some((word) => words.has(word))
      );
    })
    .map(({ id }) => id);
  const [first] = stale;
  const text = title.slice(0, interviewLimits.fact);
  if (first !== undefined) {
    return {
      progress: withFacts(
        progress,
        [first],
        ({ agreed: _agreed, ...fact }) => ({
          ...fact,
          text,
          record: text,
        })
      ),
      facts: facts.filter((id) => id === first || !stale.includes(id)),
    };
  }
  if (progress.facts.length >= interviewLimits.facts) {
    return { progress, facts };
  }
  const like = progress.facts.find(({ id }) => facts.includes(id));
  const id = nextFactId(progress.facts);
  return {
    progress: {
      ...progress,
      facts: [
        ...progress.facts,
        {
          id,
          tag: like?.tag ?? "task",
          text,
          record: text,
          ...(like?.share === undefined ? {} : { share: like.share }),
        },
      ],
    },
    facts: [...facts, id],
  };
};

/** The card before them says `title` from now on. */
export const titleCard = (title: string): void => {
  const at = deck === null ? -1 : nowAt(deck.cards);
  const card = deck?.cards[at];
  const next = title.trim().replaceAll(/\s+/gu, " ");
  if (deck === null || !card || next === "" || next === card.title) {
    return;
  }
  const right = putRight(progressNow(), card, next);
  update(() => right.progress);
  keepNow();
  show({
    ...deck,
    cards: deck.cards.map((each, place) =>
      place === at
        ? { ...each, title: next, facts: right.facts, named: true }
        : each
    ),
  });
};

/** What he wrote down that is on none of the cards they kept: they agree to that too, so it is there to look through. */
export const notesBeside = (
  facts: InterviewFact[],
  cards: DeckCard[]
): InterviewFact[] => {
  const on = new Set(
    cards.flatMap(({ place, facts: ids }) => (place === "kept" ? ids : []))
  );
  return factsStanding(facts).filter(({ id }) => !on.has(id));
};

/** They leave out something he noted. */
export const leaveNoteOut = (id: string): void => {
  update((progress) => withFacts(progress, [id], takenOut));
  keepNow();
};

/** This one annoys them most, or none of them does. */
export const pickCard = (mine: number | "none"): void => {
  if (deck !== null) {
    show({ ...deck, mine });
  }
};

/**
 * What they picked is written down, in place of what they picked on an
 * earlier visit; `says` puts it in their language.
 */
export const keepPick = (says: (title: string) => string): void => {
  const { cards, mine } = deck ?? { cards: [], mine: null };
  const card = typeof mine === "number" ? cards[mine] : undefined;
  update((progress) => {
    const { facts } = progress;
    const before = facts.find((fact) => fact.out !== true && isAnnoyance(fact));
    if (card === undefined) {
      return before === undefined
        ? progress
        : withFacts(progress, [before.id], takenOut);
    }
    const picked = annoyance(card.title, says(card.title));
    if (before !== undefined) {
      return before.record === picked.record
        ? progress
        : withFacts(progress, [before.id], () => ({
            id: before.id,
            ...picked,
          }));
    }
    return facts.length >= interviewLimits.facts
      ? progress
      : {
          ...progress,
          facts: [...facts, { id: nextFactId(facts), ...picked }],
        };
  });
};

/** What stands on paper of the cards: those they kept, the one that annoys them most marked. */
export const cardsKept = (): { card: DeckCard; most: boolean }[] =>
  (deck?.cards ?? []).flatMap((card, at) =>
    card.place === "kept" ? [{ card, most: at === deck?.mine }] : []
  );
