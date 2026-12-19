import { timingOf } from "./home-mail-facts.ts";
/** Runs of this many words, two texts rarely share by chance. */
const phraseWords = 6;

/** What tells `text` apart: its longer figures, its addresses and its phrases. */
const tellsOf = (text: string): Set<string> => {
  const plain = text.toLowerCase();
  const words = plain.match(/[\p{L}\p{N}]+/gu) ?? [];
  return new Set([
    ...plain
      .split(/[\s<>()[\]",;:]+/u)
      .filter((word) => /^[^@]+@[^@]+\.[^@]+$/u.test(word)),
    ...(plain.match(/\d[\d.,]*/gu) ?? [])
      .map((figure) => figure.replaceAll(/\D/gu, ""))
      .filter((figure) => figure.length >= 4),
    ...words.flatMap((_, at) =>
      at + phraseWords <= words.length
        ? [words.slice(at, at + phraseWords).join(" ")]
        : []
    ),
  ]);
};

/** Whether `draft` carries something `theirs` holds and `its` doesn't. */
export const carries = (
  draft: string,
  its: string,
  theirs: string
): boolean => {
  const own = tellsOf(its);
  const other = tellsOf(theirs);
  return [...tellsOf(draft)].some((tell) => other.has(tell) && !own.has(tell));
};

/** Free times as a draft reads them: the instant, and how it reads where the person works. */
export const readableSlots = (
  slots: readonly { start: string; end: string }[],
  timeZone: string
) => {
  const local = new Intl.DateTimeFormat("en-GB", {
    timeZone,
    weekday: "long",
    day: "numeric",
    month: "long",
    hour: "2-digit",
    minute: "2-digit",
  });
  return slots.map((slot) => ({
    ...slot,
    local: local.format(new Date(slot.start)),
  }));
};

/** Whether `body` names the times one of the drafts of `prepared` does, which its slots stand for. */
export const keepsTimes = (
  drafts: readonly string[],
  body: string
): boolean => {
  const said = timingOf(body).join(" ");
  return drafts.some(
    (draft) => draft !== "" && timingOf(draft).join(" ") === said
  );
};
/** A time the person's calendar is taken, or one offered, in milliseconds. */
export interface TimeSpan {
  start: number;
  end: number;
}

/** Whether `slot` overlaps any of `busy`. */
export const isTaken = (slot: TimeSpan, busy: readonly TimeSpan[]): boolean =>
  busy.some(({ start, end }) => start < slot.end && slot.start < end);

/** The person's time as it was read for a run; null when no calendar could be. */
export interface FreeTime {
  now: Date;
  until: Date;
  timeZone: string;
  taken: TimeSpan[] | null;
  offered: ReturnType<typeof readableSlots>;
}

/**
 * Whether a draft may name `slot`: one of the free times it was given, or
 * a time its mail asks for that the person's calendars leave free. None
 * where no calendar was read for the card.
 */
export const isOffered = (
  { start, end }: { start: string; end: string },
  said: string,
  { now, until, timeZone, taken, offered }: FreeTime
): boolean => {
  const span = { start: Date.parse(start), end: Date.parse(end) };
  if (
    taken === null ||
    span.start <= now.getTime() ||
    span.end > until.getTime() ||
    isTaken(span, taken)
  ) {
    return false;
  }
  if (
    offered.some(
      (free) =>
        Date.parse(free.start) === span.start &&
        Date.parse(free.end) === span.end
    )
  ) {
    return true;
  }
  const hour = Number(
    new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      hourCycle: "h23",
    }).format(span.start)
  );
  const asked = new Set((said.match(/\d+/gu) ?? []).map(Number));
  return asked.has(hour) || asked.has(hour % 12 || 12);
};
