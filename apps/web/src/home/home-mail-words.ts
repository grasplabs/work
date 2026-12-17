import type { HomeRecipients } from "@grasp-os/shared/home-preferences";
import { plural, t } from "@lingui/core/macro";

import {
  formatDateTime,
  formatDayMonth,
  formatList,
  formatTime,
} from "../format.ts";
import type { CardOutcome } from "./home-card.tsx";

// What Home's mail says of itself, in a few words: when it came, who gets
// the reply, what became of a mail, and how a bundle of drafts stands. Read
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

/** A name as a row of several has room for it: the first of its words, or all of an address. */
const firstName = (name: string): string =>
  name.includes("@") ? name : (name.trim().split(/\s+/u)[0] ?? name);

/** Who several mails are from, by their first names: "Sophie, Daan and Willem". */
export const firstNames = (names: readonly string[]): string =>
  formatList([...new Set(names.map(firstName))]);

/**
 * Who a reply goes to: "Sophie Laurent", "Sophie Laurent and 2 more", or
 * the address where its first is someone other than who wrote (`sender`,
 * whom the reply made ready goes to first).
 */
export const whoGets = (
  { to, cc, bcc }: HomeRecipients,
  ready: HomeRecipients,
  sender: string | null
): string => {
  const [first = ""] = to;
  const name = sender !== null && first === ready.to[0] ? sender : first;
  const others = to.length + cc.length + bcc.length - 1;
  return others > 0
    ? plural(others, {
        one: `${name} and # more`,
        other: `${name} and # more`,
      })
    : name;
};

/** What became of a mail, for its mark: a tick, a bell, one on its way, or a neutral mark. */
export type MailMark = "done" | "later" | "sending" | "neutral";

/** What became of a mail that left, as a bundle counts it. */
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
  const kinds = new Set(outcomes.map((outcome) => marks[became(outcome)]));
  const [only = "done"] = kinds;
  return kinds.size === 1 ? only : "done";
};

/** What became of one mail, in a few words. */
export const receiptWords = (outcome: CardOutcome): string => {
  switch (outcome.kind) {
    case "sending": {
      const { to } = outcome;
      return t`Sending to ${to}`;
    }
    case "settled": {
      const { to } = outcome;
      return to === undefined ? t`Sent` : t`Sent to ${to}`;
    }
    case "muted": {
      return t`Left out similar`;
    }
    case "setAside": {
      if (outcome.state.status === "snoozed") {
        const back = formatDateTime(outcome.state.snoozeUntil);
        return t`Back at ${back}`;
      }
      return outcome.unneeded === true ? t`Dismissed` : t`Marked done`;
    }
    default: {
      return outcome satisfies never;
    }
  }
};

/** Every draft of a bundle that went one way: "All 4 drafts sent", "4 drafts snoozed". */
const allWords = (way: Became, total: number): string =>
  ({
    sending: () =>
      plural(total, { one: "Sending # draft", other: "Sending # drafts" }),
    sent: () =>
      plural(total, { one: "# draft sent", other: "All # drafts sent" }),
    done: () =>
      plural(total, {
        one: "# draft marked done",
        other: "All # drafts marked done",
      }),
    snoozed: () =>
      plural(total, { one: "# draft snoozed", other: "# drafts snoozed" }),
    dismissed: () =>
      plural(total, { one: "# draft dismissed", other: "# drafts dismissed" }),
    muted: () =>
      plural(total, { one: "# draft left out", other: "# drafts left out" }),
  })[way]();

/** Some of a bundle that went one way, beside others: "2 sent". */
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
 * How a bundle of `total` drafts stands, each that left by its own name:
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
    return plural(total, { one: "# draft ready", other: "# drafts ready" });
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
