import { addWorkingDays, daysBetween } from "@grasp-os/shared/admin/org-record";
import { dismissibleWaitingKinds } from "@grasp-os/shared/waiting";
import type {
  HomeItemSource,
  HomeItemStateEntry,
  WaitingFeed,
  WaitingItem,
} from "@grasp-os/shared/waiting";

import { dayOnClock } from "../day-on-clock.ts";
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

/** The body an item is drawn on: to approve, to decide, to know, or a brief item. */
export type HomeBodyKind =
  | "teammateDraft"
  | "teammateHandover"
  | "action"
  | "decision"
  | "notice"
  | "brief";

/** Each kind's body: the one place a kind is dispatched. */
const bodyKinds: Readonly<Record<WaitingItem["kind"], HomeBodyKind>> = {
  teammateDraft: "teammateDraft",
  teammateHandover: "teammateHandover",
  heldWrite: "action",
  heldStart: "action",
  permissionRequest: "action",
  unknownOutcome: "decision",
  decision: "decision",
  openQuestion: "decision",
  signInAgain: "decision",
  bindingApproval: "decision",
  skillShare: "decision",
  stoppedSchedule: "notice",
  workflowChanged: "notice",
  packageNotice: "notice",
  stoppedEvents: "notice",
  droppedEvents: "notice",
  appMessage: "notice",
  routine: "notice",
  teammateChat: "notice",
  brief: "brief",
};

export interface HomeItem {
  /** Core's ID of it, stable from one read to the next: `?item=` names it. */
  id: string;
  subject: WaitingItem;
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
  /** For how many days a mail waits for the person's answer, once that is too long (`waitedDays`). */
  waited: number | undefined;
  /** The connection it is about; none for Grasp's own. */
  source: HomeItemSource | undefined;
  /** Where it can be opened. */
  target: Target | undefined;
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

/** The working days after which a mail nobody answered has waited too long: as many as core gives those the person wrote to (home-follow-ups.ts). */
const answeredWithin = 3;

/**
 * For how many days a mail waits for the person's answer, once that is
 * `answeredWithin` working days or more; none for what they may leave
 * (priority 5), nor for a mail of their own that waits for someone else's.
 */
const waitedDays = (
  subject: WaitingItem,
  readAt: string
): number | undefined => {
  if (
    subject.kind !== "brief" ||
    subject.entry.kind !== "reply" ||
    subject.entry.followUpOn !== undefined ||
    subject.entry.priority === 5
  ) {
    return undefined;
  }
  const came = dayOnClock(subject.entry.latestAt);
  const today = dayOnClock(readAt);
  return today >= addWorkingDays(came, answeredWithin)
    ? daysBetween(came, today)
    : undefined;
};

/** How pressing a mail is, 1 the most, and at least 2 once it has waited too long; 0 for anything else. */
const pressing = ({ subject, waited }: HomeItem): number => {
  if (subject.kind !== "brief" || subject.entry.kind !== "reply") {
    return 0;
  }
  const { priority } = subject.entry;
  return waited === undefined ? priority : Math.min(priority, 2);
};

/**
 * Urgent first, then soonest meetings, then mail with the most pressing
 * first, and of those as pressing the one that has waited too long, the
 * longest first, or it would sink under each new one; then newest, then by
 * title: Home's own order.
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
    (b.waited ?? 0) - (a.waited ?? 0) ||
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
  openWaitingItems(feed).filter(
    (item) => item.kind !== "teammateDraft" || item.draft.state === "review"
  ).length;

/** One item on Home, from what it was made of. */
const homeItemOf = (
  subject: WaitingItem,
  directory: Directory,
  feed: WaitingFeed
): HomeItem => ({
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
  waited: waitedDays(subject, feed.readAt),
  source: subject.source,
  dismissible: dismissibleWaitingKinds.has(subject.kind),
  state: feed.itemStates[subject.id],
});

/** Home's items from what it read, each in its place. */
export const homeItemsOf = ({
  feed,
  directory,
}: Pick<WaitingRead, "feed" | "directory">): HomeItems => {
  const items = feed.items.map((subject) =>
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
