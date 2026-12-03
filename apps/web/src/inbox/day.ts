import type { IconData } from "@grasp-os/ui/lib/icons";

import type { AppCardGroundHue } from "../apps/app-card/ground.tsx";
import type { InboxItem } from "./items.ts";

// The Inbox as the person's day (inbox-page.tsx): what needs them now,
// what is ready for later today, and what comes up this week, each a card
// of five parts, the same everywhere: a title, why it is here in a
// sentence, up to three facts, what to do, and a chat about it. Urgency is
// said by where a card stands, never by colour. The Brain writes
// the day: what waits on the person (items.ts) stands in it too, urgent
// now, the rest later today.

/** When a card needs the person: now, later today, or this week. */
export type Horizon = "now" | "today" | "week";

/** The day's parts, in the order the page shows them. */
export const horizons: readonly Horizon[] = ["now", "today", "week"];

/** Where a card's facts came from: an app, and what in it. */
export interface DaySource {
  name: string;
  /** What in it, in a few words ("Call, 18 Nov"). */
  detail: string;
  /** Its mark, where Grasp has one; its first letter otherwise. */
  logo?: IconData;
  /** Where it opens in the app itself, in a new tab. */
  href: string;
}

/** A card of the day: the Brain's, not something that waits on an answer. */
export interface DayCard {
  /** Stable from one read to the next, in the page's address (`?item=`). */
  id: string;
  horizon: Horizon;
  /** The company or person it is about, for the day by who. */
  about?: string;
  /** A word or two on its band, the Brain's: its time and what it is ("11:00", "Renewal"). */
  tags: string[];
  /** The hue its band is turned to, by what it is; left out, the light's own green. */
  hue?: AppCardGroundHue;
  /** Its name in a few words, for the sidebar ("Van Dijk renewal"); its title otherwise. */
  short?: string;
  /** Its time today, where it has one ("11:00"). */
  at?: string;
  /** What it is, with its time where it has one ("Van Dijk renewal at 11:00"). */
  title: string;
  /** Why it is here, in one sentence. */
  why: string;
  /** Up to three facts, each a label and a short figure. */
  facts: { label: string; value: string }[];
  /** A Brain question's answers, pressed to answer it, in place of its action. */
  choices: string[];
  /** The card's one quiet action: it opens the card. */
  action: string;
  /** What its Chat asks Grasp, in the person's words. */
  ask: string;
  source: DaySource;
  /** What the open card says under it. */
  brief: {
    /** What to know, a sentence each. */
    points: string[];
    sources: DaySource[];
  };
}

/** The day, as the Brain wrote it: its note at the head, then its cards. */
export interface Day {
  /** Two sentences: what matters most today, and what else is ready. */
  note: string;
  cards: DayCard[];
}

/** Where a thing that waits stands in the day: blocking work, now; the rest later today. */
export const horizonOf = (item: InboxItem): Horizon =>
  item.urgent ? "now" : "today";

/** One thing in the day, by its ID: something that waits on the person, or a card of the Brain's. */
export type DayEntry =
  | { id: string; horizon: Horizon; item: InboxItem; card?: undefined }
  | { id: string; horizon: Horizon; card: DayCard; item?: undefined };

/** What waits, each kind together where its first one stands, so a kind can stand as one card. */
const kindsTogether = (items: readonly InboxItem[]): InboxItem[] => {
  const kinds = [...new Set(items.map(({ kind }) => kind))];
  return kinds.flatMap((kind) => items.filter((item) => item.kind === kind));
};

/**
 * What waits and the day's cards, in the page's order, by horizon: now,
 * what blocks work before the Brain's cards; later, the Brain's first, its
 * times leading. What waits stands kind by kind.
 */
export const entriesOf = (
  items: readonly InboxItem[],
  cards: readonly DayCard[]
): DayEntry[] =>
  horizons.flatMap((horizon) => {
    const waiting = kindsTogether(
      items.filter((item) => horizonOf(item) === horizon)
    ).map((item) => ({ id: item.id, horizon, item }));
    const brain = cards
      .filter((card) => card.horizon === horizon)
      .map((card) => ({ id: card.id, horizon, card }));
    return horizon === "now" ? [...waiting, ...brain] : [...brain, ...waiting];
  });

/** The part of the day it is, at `hour`, for the greeting. */
export const partOfDay = (
  hour: number
): "morning" | "afternoon" | "evening" => {
  if (hour < 12) {
    return "morning";
  }
  return hour < 18 ? "afternoon" : "evening";
};

/**
 * How the page lays the day out: the day as Grasp drew it (the
 * greeting, the list and the cards, lab/stream.tsx), the Inbox's own;
 * by when, by who, or one at a time; and,
 * for a while, the Directions board (lab/lab.tsx), looks for the cards
 * to choose from, and the Basis board (lab/basis.tsx), their foundation.
 */
export type DayView = "day" | "quiet" | "who" | "focus" | "lab" | "basis";

/** Each way to lay the day out, in the order the page offers them. */
export const dayViews: readonly DayView[] = [
  "day",
  "quiet",
  "who",
  "focus",
  "lab",
  "basis",
];
