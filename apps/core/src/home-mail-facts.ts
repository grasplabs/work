import { unresolvedPlaceholdersOf } from "@grasp-os/shared/home-skills";

/** The languages a reply's days and months are read in: those Grasp speaks. */
const languages = ["en", "de", "nl", "es", "fr"];

/** The words that name a day or a month, in lower case. */
const dayWords = (): Set<string> =>
  new Set(
    languages.flatMap((language) => {
      const named = (
        options: Intl.DateTimeFormatOptions,
        dates: readonly number[]
      ) => {
        const format = new Intl.DateTimeFormat(language, {
          ...options,
          timeZone: "UTC",
        });
        return dates.map((date) => format.format(date).toLowerCase());
      };
      const near = new Intl.RelativeTimeFormat(language, { numeric: "auto" });
      return [
        ...named(
          { weekday: "long" },
          [4, 5, 6, 7, 8, 9, 10].map((day) => Date.UTC(2026, 0, day))
        ),
        ...named(
          { month: "long" },
          Array.from({ length: 12 }, (_, month) => Date.UTC(2026, month, 1))
        ),
        ...[0, 1].map((days) => near.format(days, "day").toLowerCase()),
      ];
    })
  );

/** What `text` says of when, however it is laid out: its figures, days and months. */
export const timingOf = (text: string): string[] => {
  const days = dayWords();
  return (text.toLowerCase().match(/\p{L}+(?:['’]\p{L}+)?|\d+/gu) ?? [])
    .filter((word) => /^\d/u.test(word) || days.has(word))
    .toSorted();
};

const normalizedDayWords = (): Set<string> =>
  new Set([...dayWords()].map((word) => word.replaceAll("’", "'")));

const sentenceStart = /(?:^|[.!?\n:;]\s*)["'“‘([]*$/u;
const morningGreetings = new Set(["guten", "gute", "schönen", "schonen"]);
const spanishMorning = new Set(["la", "esta"]);

const isDateUse = (
  lower: string,
  raw: string,
  before: string,
  prev: string | undefined,
  next: string | undefined
): boolean => {
  if (lower === "may" || lower === "march") {
    const nearNumber =
      (prev !== undefined && /^\d/u.test(prev)) ||
      (next !== undefined && /^\d/u.test(next));
    const midSentenceCapital =
      /^\p{Lu}/u.test(raw) && !sentenceStart.test(before);
    return nearNumber || midSentenceCapital;
  }
  if (lower === "morgen") {
    return prev === undefined || !morningGreetings.has(prev.toLowerCase());
  }
  if (lower === "mañana") {
    return prev === undefined || !spanishMorning.has(prev.toLowerCase());
  }
  return true;
};

/** Date and time tokens for rewrite preservation, skipping non-date uses of ambiguous words. */
const protectedTimingOf = (text: string): string[] => {
  const days = normalizedDayWords();
  const tokens = [...text.matchAll(/\p{L}+(?:['’]\p{L}+)?|\d+/gu)];
  const kept: string[] = [];
  for (const [index, token] of tokens.entries()) {
    const [raw] = token;
    if (/^\d/u.test(raw)) {
      kept.push(raw);
      continue;
    }
    const lower = raw.toLowerCase().replaceAll("’", "'");
    if (
      days.has(lower) &&
      isDateUse(
        lower,
        raw,
        text.slice(0, token.index),
        tokens[index - 1]?.[0],
        tokens[index + 1]?.[0]
      )
    ) {
      kept.push(lower);
    }
  }
  return kept.toSorted();
};

const beforeTime = String.raw`(?:at|from|until|till|by|on|um|ab|bis|gegen|am|om|vanaf|tot|rond|op|a las|a la|desde|hasta|el|à|dès|vers|jusqu'à|le)\s+`;
const clock = String.raw`(?:[01]?\d|2[0-3])`;
/** Dates and times of day in figures, told from a duration, a count, a size and "24/7". */
const appointments = [
  // 10:30, 3 pm, 14 Uhr: always a time of day.
  String.raw`${clock}:[0-5]\d`,
  String.raw`${clock}(?:[:.][0-5]\d)?\s*(?:am|pm|a\.m\.|p\.m\.|uhr)`,
  String.raw`${clock}[.:][0-5]\d\s*(?:uur|h)`,
  // "1 uur" and "1h30" last that long, unless they are at that time.
  String.raw`${beforeTime}${clock}(?:\s*(?:uur|h)(?:\s*[0-5]\d)?|[.:][0-5]\d)`,
  String.raw`\d{4}[-/.]\d{1,2}[-/.]\d{1,2}|\d{1,2}[-/.]\d{1,2}[-/.](?:\d{4}|\d{2})`,
  String.raw`(?!24/7)(?:0?[1-9]|[12]\d|3[01])/(?:0?[1-9]|[12]\d|3[01])`,
  String.raw`${beforeTime}\d{1,2}-\d{1,2}`,
];
const appointment = new RegExp(
  String.raw`(?<![\p{L}\d.,:/-])(?:${appointments.join("|")})(?![\p{L}\d]|[.,:/-]\d)`,
  "iu"
);
// A count or a duration in a demo reply is not a proposed appointment.
export const namesAppointment = (text: string) =>
  appointment.test(text) ||
  protectedTimingOf(text).some(
    (token) => !/^\d|^(?:today|heute|vandaag|hoy|aujourd'hui)$/u.test(token)
  );

// Keep paths, queries and address tags intact, excluding surrounding prose
// punctuation. Match bare domains as well as links with an explicit scheme.
export const destination =
  /(?<![\p{L}\p{N}_.%+'-])(?:[a-z][\w+.-]*:\/\/|[\p{L}\p{N}_.%+'-]+@|[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,})[^\s<>"\]]*/giu;

const distinct = (values: string[]) => [...new Set(values)].toSorted();

/** Compare complete replies so editing part of a gap, number or link cannot change it. */
export const protectedParts = (text: string) =>
  JSON.stringify([
    unresolvedPlaceholdersOf(text).toSorted(),
    distinct(
      text.replaceAll(/[–—]/gu, "-").match(/\p{N}+(?:[.,:/-]\p{N}+)*/gu) ?? []
    ),
    distinct(protectedTimingOf(text)),
    distinct(
      (text.match(destination) ?? []).map((value) =>
        value.replace(/(?<![.,;:!?)])[.,;:!?)]+$/u, "")
      )
    ),
  ]);
