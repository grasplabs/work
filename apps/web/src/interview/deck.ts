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
import {
  heldId,
  keepNow,
  keptSoFar,
  onHeldChange,
  onTaken,
  progressNow,
  update,
} from "./kept.ts";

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
  /** Every fact this card stands for in the current editing round, including any detached before it is kept. */
  had: string[];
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
/** What they did with the cards of the held interview, for the next time they are made. */
let last: DeckCard[] = [];
/** What the deck was made of: another interview, or edits/removals since, asks for another. */
let madeOf = "";
/** Pending reveal timer from the current `makeDeck` call. */
let dealTimer: number | undefined;
/** Bumped on every new request or interview switch so late async replies do nothing. */
let request = 0;
const listeners = new Set<() => void>();
const tellAll = (): void => {
  for (const tell of listeners) {
    tell();
  }
};
const show = (next: Deck | null): void => {
  deck = next;
  if (next !== null) {
    last = next.cards;
  }
  tellAll();
};
const resetDeck = (): void => {
  request += 1;
  window.clearTimeout(dealTimer);
  dealTimer = undefined;
  deck = null;
  last = [];
  madeOf = "";
  tellAll();
};
onHeldChange(resetDeck);
onTaken(resetDeck);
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
const writtenOf = (
  ids: string[],
  progress: InterviewProgress = progressNow()
): string =>
  JSON.stringify(
    factsStanding(progress.facts)
      .filter(({ id }) => ids.includes(id))
      .map(({ id, text }) => [id, text])
  );

/** What a deck depends on: the held interview, every standing sentence they said, and standing notes. */
const deckKey = (interview: string, progress: InterviewProgress): string =>
  JSON.stringify([
    interview,
    progress.startedAt,
    sentencesSaid(progress.lines),
    factsStanding(progress.facts).map(({ id, text }) => [id, text]),
  ]);

/** Keeps `madeOf` in sync after the deck itself edits or removes a fact, so pausing and resuming keeps the deck. */
const syncDeckKey = (): void => {
  const interview = heldId();
  if (deck !== null && interview !== null && madeOf !== "") {
    madeOf = deckKey(interview, progressNow());
  }
};

const both = (one: string[], other: string[]): string[] => [
  ...new Set([...one, ...other]),
];

/** A card before it lies there: one that lay there before keeps its light. */
type Dealt = Omit<DeckCard, "feels"> & Partial<Pick<DeckCard, "feels">>;

/** `card` made anew, where they said yes to `was` before: it is still right, unless there is more or changed facts to it now. */
const again = (
  card: InterviewCard,
  was: DeckCard,
  said: Set<string>,
  reassigned: ReadonlySet<string>
): Dealt => {
  const facts = both(
    was.facts.filter((id) => !reassigned.has(id)),
    card.facts
  );
  const rewritten = writtenOf(facts) !== was.agreedTo;
  const more = card.said.some((sentence) => !was.said.includes(sentence));
  const dropped = was.said.some((sentence) => !said.has(sentence));
  const same = !rewritten && !more && !dropped;
  return {
    title: same || (was.named && !rewritten) ? was.title : card.title,
    said: both(
      was.said.filter((sentence) => said.has(sentence)),
      card.said
    ).slice(0, cardLimits.said),
    facts,
    had: facts,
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
  const next = cards.flatMap((made, at): Dealt[] => {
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
      return [
        {
          ...card,
          had: card.facts,
          named: false,
          place: "waits",
          agreedTo: null,
        },
      ];
    }
    kept.delete(was);
    const reassigned = new Set(
      cards.flatMap((other, otherAt) => (otherAt === at ? [] : other.facts))
    );
    return [again(card, was, said, reassigned)];
  });
  const still = [...kept].filter(
    (card) =>
      card.said.length > 0 &&
      card.said.every((sentence) => said.has(sentence)) &&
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
  if (!(await keptSoFar())) {
    return [];
  }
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

/** Has the cards made of what they said so far; the ones there stay when nothing changed since. */
export const makeDeck = async (): Promise<void> => {
  const interview = heldId();
  if (interview === null) {
    return;
  }
  const of = deckKey(interview, progressNow());
  if (of === madeOf) {
    return;
  }
  madeOf = of;
  request += 1;
  const mine = request;
  window.clearTimeout(dealTimer);
  dealTimer = undefined;
  show(null);
  const since = performance.now();
  const cards = await cardsMade();
  if (request !== mine || heldId() !== interview) {
    return;
  }
  dealTimer = window.setTimeout(
    () => {
      dealTimer = undefined;
      if (request === mine && heldId() === interview) {
        show(deckOf(cards, last));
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
        each === at
          ? {
              ...card,
              had: place === "kept" ? card.facts : card.had,
              place,
              agreedTo: writtenOf(card.facts),
            }
          : card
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

/** They leave the card out, and with it every fact it represented. */
export const leaveCardOut = (): void => {
  const card = deck?.cards[nowAt(deck.cards)];
  if (card === undefined) {
    return;
  }
  update((progress) => withFacts(progress, card.had, takenOut));
  syncDeckKey();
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
  syncDeckKey();
  keepNow();
  show({
    ...deck,
    cards: deck.cards.map((each, place) =>
      place === at
        ? {
            ...each,
            title: next,
            facts: right.facts,
            had: both(each.had, right.facts),
            named: true,
          }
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
  syncDeckKey();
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

/** Whether a kept card still holds against `progress`: its quotes stand and its notes haven't changed. */
const cardStands = (
  card: DeckCard,
  progress: InterviewProgress,
  stands: ReadonlySet<string>
): boolean =>
  (card.said.length > 0
    ? card.said.every((sentence) => stands.has(sentence))
    : card.facts.length > 0) &&
  writtenOf(card.facts, progress) === card.agreedTo;

/** What stands on paper of the cards: those they kept that still match `progress`, the one that annoys them most marked. */
export const cardsKept = (
  progress: InterviewProgress = progressNow()
): { card: DeckCard; most: boolean }[] => {
  if (deck === null || heldId() === null) {
    return [];
  }
  const stands = new Set(sentencesSaid(progress.lines).map(({ text }) => text));
  return deck.cards.flatMap((card, at) =>
    card.place === "kept" && cardStands(card, progress, stands)
      ? [{ card, most: at === deck?.mine }]
      : []
  );
};
