import type { UnknownOutcomeListing } from "@grasp-os/shared/connect";
import { dismissibleWaitingKinds } from "@grasp-os/shared/waiting";
import type {
  HomeItemSource,
  HomeItemStateEntry,
  WaitingFeed,
  WaitingItem,
} from "@grasp-os/shared/waiting";

import type { Directory } from "../directory.ts";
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

/** What an item on Home was made from. */
export type HomeSubject = WaitingItem | EveryonesOutcomeItem;

/** The body an item is drawn on: to approve, to decide, to know, or a brief item. */
export type HomeBodyKind = "action" | "decision" | "notice" | "brief";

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
  stoppedSchedule: "notice",
  workflowChanged: "notice",
  packageNotice: "notice",
  stoppedEvents: "notice",
  droppedEvents: "notice",
  appMessage: "notice",
  brief: "brief",
};

export interface HomeItem {
  /** Core's ID of it, stable from one read to the next: `?item=` names it. */
  id: string;
  subject: HomeSubject;
  body: HomeBodyKind;
  /** What to do, a verb first: the list's row and the card's head say it. */
  title: string;
  /**
   * What it is about, in a few words: who it comes from. Only the card of
   * a change whose answer was lost says it (`OutcomeBody`), as who made it.
   */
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
  /** In Home's own order (`homeOrder`). */
  openItems: HomeItem[];
  /** The soonest back first. */
  snoozedItems: HomeItem[];
  dismissedItems: HomeItem[];
}

/** Where a kind of item stands: urgent first, then the day's meetings, then mail, then the rest. */
const orderBucket = ({ urgent, subject }: HomeItem): number => {
  if (urgent) {
    return 0;
  }
  if (subject.kind !== "brief") {
    return 3;
  }
  return subject.entry.kind === "meeting" ? 1 : 2;
};

/** How pressing a mail is, 1 the most; 0 for anything else. */
const pressing = ({ subject }: HomeItem): number =>
  subject.kind === "brief" && subject.entry.kind === "reply"
    ? subject.entry.priority
    : 0;

/**
 * Urgent first, then soonest meetings, then mail with the most pressing
 * first, then newest, then by title: Home's own order.
 */
export const homeOrder = (a: HomeItem, b: HomeItem): number => {
  const bucket = orderBucket(a) - orderBucket(b);
  if (bucket !== 0) {
    return bucket;
  }
  if (orderBucket(a) === 1) {
    return a.at.localeCompare(b.at) || a.title.localeCompare(b.title);
  }
  return (
    pressing(a) - pressing(b) ||
    b.at.localeCompare(a.at) ||
    a.title.localeCompare(b.title)
  );
};

/** When a snoozed item comes back; the end of time for any other. */
const backAt = ({ state }: HomeItem): string =>
  state?.status === "snoozed" ? state.snoozeUntil : "9999";

/** The feed's items the person has not set aside: what waits on them now. */
export const openWaitingItems = (feed: WaitingFeed): WaitingItem[] =>
  feed.items.filter(({ id }) => feed.itemStates[id] === undefined);

/**
 * How many things wait on the person now: Home's count and the sidebar's.
 * The facts their sources disagree on are not among them: those wait in
 * Brain's Memories (To check).
 */
export const countOpenHomeItems = (feed: WaitingFeed): number =>
  openWaitingItems(feed).length;

/** Count the whole mail stack, but only actual replies and future meetings. */
export const greetingCounts = (items: readonly WaitingItem[], now: Date) => {
  let replies = 0;
  let meetings = 0;
  for (const item of items) {
    if (item.kind !== "brief") {
      continue;
    }
    const { entry } = item;
    if (entry.kind === "reply") {
      if (entry.card === "needs_reply") {
        replies += 1;
      }
    } else if (
      entry.myResponse !== "declined" &&
      entry.at !== null &&
      Date.parse(entry.at) > now.getTime()
    ) {
      meetings += 1;
    }
  }
  return { open: items.length, replies, meetings };
};

/** One item on Home, from what it was made of. */
const homeItemOf = (
  subject: HomeSubject,
  directory: Directory,
  feed: WaitingFeed
): HomeItem => {
  const inFeed = subject.kind !== "everyonesOutcome";
  return {
    id: subject.id,
    subject,
    body: bodyKinds[subject.kind],
    ...itemText(subject, directory),
    at: subject.at ?? feed.readAt,
    urgent:
      subject.urgent ||
      (subject.kind === "brief" &&
        subject.entry.kind === "reply" &&
        subject.entry.priority === 1),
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

/** Home's items from what it read, each in its place. */
export const homeItemsOf = (
  read: Pick<WaitingRead, "feed" | "directory" | "everyonesOutcomes">
): HomeItems => {
  const { feed, directory } = read;
  const items = [...feed.items, ...everyonesOf(read)].map((subject) =>
    homeItemOf(subject, directory, feed)
  );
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
