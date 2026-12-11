import type { BrainContestedFact } from "@grasp-os/shared/brain-memories";
import type { UnknownOutcomeListing } from "@grasp-os/shared/connect";
import type { HomeBriefCard, HomeBriefView } from "@grasp-os/shared/home-brief";
import { dismissibleWaitingKinds } from "@grasp-os/shared/waiting";
import type {
  HomeItemSource,
  HomeItemStateEntry,
  WaitingFeed,
  WaitingItem,
} from "@grasp-os/shared/waiting";

import type { Directory } from "../directory.ts";
import { conflictItemId } from "../inbox/conflicts.ts";
import type { WaitingRead } from "../inbox/read-waiting.ts";
import type { Target } from "../inbox/target-link.tsx";
import { itemText } from "./home-item-text.ts";

// Home's items, as core's feed of what waits on the person makes them
// (`session.waiting.list`), with what the person set aside of them
// (`feed.itemStates`): open, snoozed until a time ("Later"), or
// dismissed. Each is drawn on one of three generic bodies by its kind
// alone, never by the vendor it is about: something to approve
// (`action`), something to decide or answer (`decision`), or something
// to know (`notice`). The sidebar's Home row counts the open ones of the
// same feed with `countOpenHomeItems`, so the two never disagree. Pure.

/**
 * Someone else's call of unknown outcome, for an admin to follow up: read
 * only, as only that person can say what became of it. Not in the feed
 * (core audits each read of it), so it never counts as waiting.
 */
export interface EveryonesOutcomeItem {
  kind: "everyonesOutcome";
  id: string;
  at: string;
  urgent: false;
  listing: UnknownOutcomeListing;
  /** For whom it acted, by name. */
  person: string;
}

/** A notice the person's Home brief wrote: something to know, theirs alone. */
export interface BriefNoticeItem {
  kind: "briefNotice";
  id: string;
  at: string;
  urgent: false;
  card: HomeBriefCard;
}

/** A fact Brain sources disagree on that is the viewer's to settle. */
export interface ConflictHomeItem {
  kind: "conflict";
  id: string;
  at: string;
  urgent: false;
  fact: BrainContestedFact;
  /** Whether the entity is the viewer themselves in their own store. */
  you: boolean;
}

/** What an item on Home was made from. */
export type HomeSubject =
  | WaitingItem
  | EveryonesOutcomeItem
  | BriefNoticeItem
  | ConflictHomeItem;

/** The body an item is drawn on: to approve, to decide, or to know. */
export type HomeBodyKind = "action" | "decision" | "notice";

/** Each kind's body: the one place a kind is dispatched. */
const bodyKinds: Readonly<Record<HomeSubject["kind"], HomeBodyKind>> = {
  heldWrite: "action",
  heldStart: "action",
  permissionRequest: "action",
  unknownOutcome: "decision",
  decision: "decision",
  openQuestion: "decision",
  signInAgain: "decision",
  bindingApproval: "decision",
  skillShare: "decision",
  everyonesOutcome: "decision",
  conflict: "decision",
  stoppedSchedule: "notice",
  workflowChanged: "notice",
  packageNotice: "notice",
  stoppedEvents: "notice",
  droppedEvents: "notice",
  appMessage: "notice",
  briefNotice: "notice",
};

export interface HomeItem {
  /** Core's ID of it, stable from one read to the next: `?item=` names it. */
  id: string;
  subject: HomeSubject;
  body: HomeBodyKind;
  /** What to do, a verb first: the list's row and the card's head say it. */
  title: string;
  /** What it is about, in a few words: the row's second line. */
  context: string;
  /** When it came in (ISO 8601); as of the read when core keeps no date. */
  at: string;
  /** Something stops until it is settled. */
  urgent: boolean;
  /** The connection it is about; none for Grasp's own. */
  source: HomeItemSource | undefined;
  /** Where it can be opened. */
  target: Target | undefined;
  /** Set aside for later: only what waits in the feed can be. */
  snoozable: boolean;
  /** A notice, which settles nothing: dismissed rather than decided. */
  dismissible: boolean;
  /** What the person set it aside as, while it lasts. */
  state: HomeItemStateEntry | undefined;
}

/** Home's items: what waits now, what waits for later, and what was dismissed. */
export interface HomeItems {
  /** Urgent first, then the newest. */
  openItems: HomeItem[];
  /** The soonest back first. */
  snoozedItems: HomeItem[];
  dismissedItems: HomeItem[];
}

/** Urgent first, then the newest, then by title: Home's own order. */
export const homeOrder = (a: HomeItem, b: HomeItem): number =>
  Number(b.urgent) - Number(a.urgent) ||
  b.at.localeCompare(a.at) ||
  a.title.localeCompare(b.title);

/** When a snoozed item comes back; the end of time for any other. */
const backAt = ({ state }: HomeItem): string =>
  state?.status === "snoozed" ? state.snoozeUntil : "9999";

/** The feed's items the person has not set aside: what waits on them now. */
export const openWaitingItems = (feed: WaitingFeed): WaitingItem[] =>
  feed.items.filter(({ id }) => feed.itemStates[id] === undefined);

/** The brief's notices still open: a snooze that ran out reads open. */
const openBriefCards = (brief: HomeBriefView | undefined): HomeBriefCard[] =>
  (brief?.cards ?? []).filter(({ status }) => status === "open");

/**
 * How many things wait on the person now, of what waits, their brief's
 * notices, and open Brain memory disagreements: Home's count and the sidebar's.
 */
export const countOpenHomeItems = (
  feed: WaitingFeed,
  brief?: HomeBriefView,
  conflicts?: readonly BrainContestedFact[]
): number =>
  openWaitingItems(feed).length +
  openBriefCards(brief).length +
  (conflicts?.length ?? 0);

/** What the person set a brief's notice aside as, as Home keeps it for any item. */
export const briefStateOf = (
  card: HomeBriefCard
): HomeItemStateEntry | undefined => {
  if (card.status === "snoozed" && card.snoozeUntil !== null) {
    return {
      status: "snoozed",
      snoozeUntil: card.snoozeUntil,
      updatedAt: card.updatedAt,
    };
  }
  return card.status === "dismissed"
    ? { status: "dismissed", updatedAt: card.updatedAt }
    : undefined;
};

/** One item on Home, from what it was made of. */
const homeItemOf = (
  subject: HomeSubject,
  directory: Directory,
  feed: WaitingFeed
): HomeItem => {
  if (subject.kind === "briefNotice") {
    const { card } = subject;
    return {
      id: subject.id,
      subject,
      body: "notice",
      ...itemText(subject, directory),
      at: subject.at,
      urgent: false,
      source: card.source,
      snoozable: true,
      dismissible: true,
      state: briefStateOf(card),
    };
  }
  const inFeed =
    subject.kind !== "everyonesOutcome" && subject.kind !== "conflict";
  return {
    id: subject.id,
    subject,
    body: bodyKinds[subject.kind],
    ...itemText(subject, directory),
    at: subject.at ?? feed.readAt,
    urgent: subject.urgent,
    source: inFeed ? subject.source : undefined,
    snoozable: inFeed,
    dismissible: inFeed && dismissibleWaitingKinds.has(subject.kind),
    state: feed.itemStates[subject.id],
  };
};

/** Everyone's calls of unknown outcome, as Home lists them for an admin. */
const everyonesOf = ({
  everyonesOutcomes,
}: Pick<WaitingRead, "everyonesOutcomes">): EveryonesOutcomeItem[] =>
  (everyonesOutcomes?.listed ?? []).map((listing) => ({
    kind: "everyonesOutcome",
    id: `everyonesOutcome:${listing.id}`,
    at: listing.sentAt,
    urgent: false,
    listing,
    person:
      everyonesOutcomes?.people.get(listing.onBehalfOf) ?? listing.onBehalfOf,
  }));

/** Brain memory disagreements for the person to settle, newest side first. */
const conflictsOf = (
  read: Pick<WaitingRead, "feed" | "conflicts" | "ownEntity">
): ConflictHomeItem[] =>
  (read.conflicts ?? []).map((fact) => {
    let newest = fact.sides[0]?.learnedAt ?? read.feed.readAt;
    for (const side of fact.sides) {
      if (side.learnedAt > newest) {
        newest = side.learnedAt;
      }
    }
    return {
      kind: "conflict",
      id: conflictItemId(fact.about.entity, fact.attribute),
      at: newest,
      urgent: false,
      fact,
      you:
        fact.about.entity.store === "own" &&
        fact.about.entity.id === read.ownEntity,
    };
  });

/** The brief's notices, as Home lists them beside what waits. */
const briefOf = (brief: HomeBriefView | undefined): BriefNoticeItem[] =>
  (brief?.cards ?? []).map((card) => ({
    kind: "briefNotice",
    id: `briefNotice:${card.id}`,
    at: card.createdAt,
    urgent: false,
    card,
  }));

/** Home's items from what it read, each in its place. */
export const homeItemsOf = (
  read: Pick<
    WaitingRead,
    "feed" | "directory" | "everyonesOutcomes" | "conflicts" | "ownEntity"
  >,
  brief?: HomeBriefView
): HomeItems => {
  const { feed, directory } = read;
  const items = [
    ...feed.items,
    ...everyonesOf(read),
    ...briefOf(brief),
    ...conflictsOf(read),
  ].map((subject) => homeItemOf(subject, directory, feed));
  return {
    openItems: items
      .filter(({ state }) => state === undefined)
      .toSorted(homeOrder),
    snoozedItems: items
      .filter(({ state }) => state?.status === "snoozed")
      .toSorted((a, b) => backAt(a).localeCompare(backAt(b))),
    dismissedItems: items
      .filter(({ state }) => state?.status === "dismissed")
      .toSorted(homeOrder),
  };
};
