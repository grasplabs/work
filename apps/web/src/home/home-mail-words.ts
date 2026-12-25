import type {
  HomeRecipients,
  ReplyBriefEntry,
} from "@grasp-os/shared/home-preferences";
import { plural, t } from "@lingui/core/macro";

import {
  formatDateTime,
  formatDayMonth,
  formatList,
  formatTime,
} from "../format.ts";
import type { CardOutcome } from "./home-card.tsx";
import { everyoneOf } from "./home-recipients.ts";

// What Home's mail says of itself, in a few words: when it came, who gets
// the reply, what became of a mail, and how all of it stands. Read
// where it is drawn, never at module load, so it follows the page's
// language. Pure.

/** When a mail came, as quiet as it can be said: the time today, "Yesterday", else the day. */
export const mailTime = (iso: string, now: Date): string => {
  const at = new Date(iso);
  if (at.toDateString() === now.toDateString()) {
    return formatTime(at);
  }
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  return at.toDateString() === yesterday.toDateString()
    ? t`Yesterday`
    : formatDayMonth(at);
};

/** For how many days a mail waits for the person's answer, in the place of when it came. */
export const waitedWords = (days: number): string =>
  plural(days, { one: "Waiting for # day", other: "Waiting for # days" });

/** The same wait where a narrow row has no room for the full sentence. */
export const waitedShortWords = (days: number): string =>
  plural(days, { one: "# day", other: "# days" });

/** Who a mail is from, or to when the person sent it themself: "To Sophie". */
export const whoOf = ({
  from: name,
  followUpOn,
}: Pick<ReplyBriefEntry, "followUpOn" | "from">): string | null =>
  name === null || followUpOn === undefined ? name : t`To ${name}`;

/** A name as a row of several has room for it: the first of its words, or all of an address. */
const firstName = (name: string): string =>
  name.includes("@") ? name : (name.trim().split(/\s+/u)[0] ?? name);

/** How many of a list a line has room for. */
const itemsShown = 3;

/** A list in one line: "€1,150, 10% and 5 working", or "€1,150, 10%, 5 working and 4 more". */
export const firstFew = (items: readonly string[]): string => {
  const more = items.length - itemsShown;
  return formatList(
    more > 0
      ? [
          ...items.slice(0, itemsShown),
          plural(more, { one: "# more", other: "# more" }),
        ]
      : items
  );
};

/** Who several mails are from, by their first names: "Sophie, Daan and Willem", or "Sophie, Daan, Willem and 7 more". */
export const firstNames = (names: readonly string[]): string =>
  firstFew([...new Set(names.map(firstName))]);

/**
 * Who a reply goes to: "sophie@laurent.example and 2 more", by the first
 * address in To. Only who wrote (`sender`) has a name, and only while the
 * mail goes to the very address they wrote from: a reply they asked to have
 * elsewhere, or one to whom they introduced, goes to someone else.
 */
export const whoGets = (
  people: HomeRecipients,
  sender: { name: string | null; address: string | null }
): string => {
  const first = (people.to[0] ?? "").trim().toLowerCase();
  const name =
    sender.name !== null && first === sender.address?.trim().toLowerCase()
      ? sender.name
      : first;
  const others = everyoneOf(people).length - 1;
  return others > 0
    ? plural(others, {
        one: `${name} and # more`,
        other: `${name} and # more`,
      })
    : name;
};

/** What became of a mail, for its mark: a tick, a bell, one on its way, or a neutral mark. */
export type MailMark = "done" | "later" | "sending" | "neutral";

/** What became of a mail that left, as the card of them all counts it. */
type Became = "sending" | "sent" | "done" | "snoozed" | "dismissed" | "muted";

const became = (outcome: CardOutcome): Became => {
  switch (outcome.kind) {
    case "sending": {
      return "sending";
    }
    case "settled": {
      return outcome.result === "sent" ? "sent" : "done";
    }
    case "muted": {
      return "muted";
    }
    case "checked": {
      return outcome.card.state === "done" ? "done" : "dismissed";
    }
    case "setAside": {
      if (outcome.state.status === "snoozed") {
        return "snoozed";
      }
      return outcome.unneeded === true ? "dismissed" : "done";
    }
    default: {
      return outcome satisfies never;
    }
  }
};

const marks: Readonly<Record<Became, MailMark>> = {
  sending: "sending",
  sent: "done",
  done: "done",
  snoozed: "later",
  dismissed: "neutral",
  muted: "neutral",
};

/** The mark of several that left, as one: theirs where they all share it, else done. */
export const markOf = (outcomes: readonly CardOutcome[]): MailMark => {
  const kinds = new Set(
    outcomes.map((outcome) =>
      outcome.kind === "settled" && outcome.result === "declined"
        ? "neutral"
        : marks[became(outcome)]
    )
  );
  const [only = "done"] = kinds;
  return kinds.size === 1 ? only : "done";
};

/** When something put off comes back: the time alone today, else the day with it. */
export const backWords = (until: string, now: Date = new Date()): string => {
  const at = new Date(until);
  if (at.toDateString() === now.toDateString()) {
    const time = formatTime(at);
    return t`Back at ${time}`;
  }
  const date = formatDateTime(at);
  return t`Back on ${date}`;
};

/** What a verdict, an answer or a reply did. */
const settledWords = ({
  result,
  to,
}: Extract<CardOutcome, { kind: "settled" }>): string => {
  if (result === "approved") {
    return t`Approved`;
  }
  if (result === "declined") {
    return t`Declined`;
  }
  if (result === "answered") {
    return t`Answered`;
  }
  return to === undefined ? t`Sent` : t`Sent to ${to}`;
};

/** What became of one card, in a few words. */
export const receiptWords = (
  outcome: CardOutcome,
  now: Date = new Date()
): string => {
  switch (outcome.kind) {
    case "sending": {
      const { to } = outcome;
      return t`Sending to ${to}`;
    }
    case "settled": {
      return settledWords(outcome);
    }
    case "muted": {
      return t`Left out similar`;
    }
    case "checked": {
      const { by, card } = outcome;
      if (card.delivery?.state === "sent") {
        const { to } = card;
        if (by !== undefined) {
          return t`Sent by ${by}`;
        }
        return to === null ? t`Sent` : t`Sent to ${to}`;
      }
      if (by !== undefined) {
        return card.state === "done" ? t`Done by ${by}` : t`Dismissed by ${by}`;
      }
      return card.state === "done" ? t`Done` : t`Dismissed`;
    }
    case "setAside": {
      if (outcome.state.status === "snoozed") {
        return backWords(outcome.state.snoozeUntil, now);
      }
      return outcome.unneeded === true ? t`Dismissed` : t`Marked done`;
    }
    default: {
      return outcome satisfies never;
    }
  }
};

/** All mail that went one way: "All 4 replies sent", "4 emails snoozed". */
const allWords = (way: Became, total: number): string =>
  ({
    sending: () =>
      plural(total, { one: "Sending # reply", other: "Sending # replies" }),
    sent: () =>
      plural(total, { one: "# reply sent", other: "All # replies sent" }),
    done: () =>
      plural(total, {
        one: "# email marked done",
        other: "All # emails marked done",
      }),
    snoozed: () =>
      plural(total, { one: "# email snoozed", other: "# emails snoozed" }),
    dismissed: () =>
      plural(total, { one: "# email dismissed", other: "# emails dismissed" }),
    muted: () =>
      plural(total, { one: "# email left out", other: "# emails left out" }),
  })[way]();

/** Some of the mail that went one way, beside others: "2 sent". */
const someWords = (way: Became, count: number): string =>
  ({
    sending: () => plural(count, { one: "# sending", other: "# sending" }),
    sent: () => plural(count, { one: "# sent", other: "# sent" }),
    done: () => plural(count, { one: "# marked done", other: "# marked done" }),
    snoozed: () => plural(count, { one: "# snoozed", other: "# snoozed" }),
    dismissed: () =>
      plural(count, { one: "# dismissed", other: "# dismissed" }),
    muted: () => plural(count, { one: "# left out", other: "# left out" }),
  })[way]();

const ways = [
  "sent",
  "sending",
  "done",
  "snoozed",
  "dismissed",
  "muted",
] as const satisfies readonly Became[];

/**
 * How a card of `total` mails stands, each that left by its own name:
 * nothing snoozed, dismissed or still on its way counts as sent.
 */
export const progressWords = (
  total: number,
  outcomes: readonly CardOutcome[]
): string => {
  const left = outcomes.map(became);
  const parts = ways
    .map((way) => ({ way, count: left.filter((each) => each === way).length }))
    .filter(({ count }) => count > 0);
  const waiting = total - left.length;
  const [first] = parts;
  if (first === undefined) {
    return plural(total, { one: "# email", other: "# emails" });
  }
  if (parts.length === 1 && waiting === 0) {
    return allWords(first.way, total);
  }
  if (parts.length === 1 && first.way === "sent") {
    const { count } = first;
    return t`${count} of ${total} sent`;
  }
  return [
    ...parts.map(({ way, count }) => someWords(way, count)),
    ...(waiting > 0
      ? [plural(waiting, { one: "# remaining", other: "# remaining" })]
      : []),
  ].join(" · ");
};
