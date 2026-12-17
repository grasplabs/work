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

// Keep paths, queries and address tags intact, excluding surrounding prose
// punctuation. Match bare domains as well as links with an explicit scheme.
const destination =
  /(?<![\p{L}\p{N}_.%+'-])(?:[a-z][\w+.-]*:\/\/|[\p{L}\p{N}_.%+'-]+@|[\p{L}\p{N}-]+(?:\.[\p{L}\p{N}-]+)*\.\p{L}{2,})[^\s<>"\]]*/giu;

const distinct = (values: string[]) => [...new Set(values)].toSorted();

/** Compare complete replies so editing part of a gap, number or link cannot change it. */
export const protectedParts = (text: string) =>
  JSON.stringify([
    unresolvedPlaceholdersOf(text).toSorted(),
    distinct(
      text.replaceAll(/[–—]/gu, "-").match(/\p{N}+(?:[.,:/-]\p{N}+)*/gu) ?? []
    ),
    distinct(timingOf(text)),
    distinct(
      (text.match(destination) ?? []).map((value) =>
        value.replace(/(?<![.,;:!?)])[.,;:!?)]+$/u, "")
      )
    ),
  ]);
