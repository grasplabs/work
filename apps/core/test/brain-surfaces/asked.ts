import { recallBudgetMax, sourceTextMaxBytes } from "@grasp-os/brain/contract";

import type { Probing, Answer } from "./probe.ts";
import { answer } from "./probe.ts";

// Questions and texts built on the markers, or on their twins, which no
// source holds, and how an answer that echoes them is compared.

/**
 * The day every marked text mentions, and no other source: a question
 * asking it otherwise (`markedDayAsked`) must answer as one asking a day
 * nobody mentions (`absentDayAsked`).
 */
export const markedDay = "13/11/2091";

/** A source's text holding every marker, and the marked day. */
export const markedText = (markers: readonly string[]): string =>
  `Withheld ${markers.join(" ")}, due ${markedDay}.`;

/**
 * The marked day as a question asks it, and a day nobody mentions, alike
 * but for their month: a word of letters, which `echoesHidden` writes as
 * a place in the list like a marker, never touching the places' digits.
 */
export const markedDayAsked = {
  month: "november",
  day: "13",
  year: "2091",
} as const;
const absentDayAsked = { month: "december", day: "13", year: "2091" } as const;

/** The same text, past the most bytes a source may have. */
export const oversizedText = (markers: readonly string[]): string =>
  markedText(markers).padEnd(sourceTextMaxBytes + 1, " x");

/**
 * A marker's twin: a word of the same length and the same kinds of
 * character (digits for digits, letters for letters), which no source
 * holds. A question asked with the twins in place of the markers is the
 * question as it would be asked of a store where the marked sources don't
 * exist: its pack must be the same, but for the words themselves.
 */
export const twinOf = (marker: string): string =>
  `u${Array.from(marker.slice(1), (character: string) =>
    /\d/u.test(character)
      ? String((Number(character) + 5) % 10)
      : String.fromCodePoint((character.codePointAt(0) ?? 0) + 6)
  ).join("")}`;

/**
 * A question built on words: the markers, or their twins; with `day`,
 * also the marked day, or for the twins a day nobody mentions.
 */
interface Asked {
  name: string;
  text: (words: readonly string[]) => string;
  budget?: number;
  asOf?: Date;
  day?: boolean;
}

/** What a pack is asked for in a probe. */
export interface PackAsk {
  question: string;
  budget: { tokens: number };
  asOf?: Date;
}

/** The first of `words`. */
export const first = (words: readonly string[]): string => words[0] ?? "";

/**
 * Questions on the markers, each asked again of their twins (`twinOf`):
 * the markers alone, as search syntax, a prefix of one, one inside an ID,
 * two quoted as a phrase, beside a date, beside the shared word (which
 * finds the reader's own source) at budgets that cut it short and one that
 * doesn't, and as of each of `moments`.
 */
const askedOf = (
  { sharedWord }: Probing,
  moments: readonly Date[]
): Asked[] => {
  const withShared = (words: readonly string[]): string =>
    `${sharedWord} ${words.join(" ")}`;
  return [
    { name: "the markers", text: (words) => words.join(" ") },
    {
      name: "the markers as search syntax",
      text: (words) =>
        `${first(words)}* OR "${words.join(" ")}" NEAR(${words.join(" ")}) text:${first(words)} ^${first(words)}`,
    },
    { name: "a marker's prefix", text: (words) => first(words).slice(0, -1) },
    { name: "a marker in an ID", text: (words) => `INV-${first(words)}-2026` },
    {
      name: "two markers quoted",
      text: (words) => `"${words.slice(0, 2).join(" ")}"`,
    },
    {
      name: "the markers and a date",
      text: (words) => `${words.join(" ")} 14 maart 2026`,
    },
    {
      name: "the markers and the day only marked sources mention",
      text: (words) => words.join(" "),
      day: true,
    },
    { name: "the shared word and the markers", text: withShared },
    ...[1, 40].map((tokens) => ({
      name: `the shared word and the markers in ${tokens} tokens`,
      text: withShared,
      budget: tokens,
    })),
    ...moments.flatMap((asOf) => [
      {
        name: `the markers as of ${asOf.toISOString()}`,
        text: (words: readonly string[]) => words.join(" "),
        asOf,
      },
      {
        name: `the shared word and the markers as of ${asOf.toISOString()}`,
        text: withShared,
        asOf,
      },
      {
        name: `the markers and the marked day as of ${asOf.toISOString()}`,
        text: (words: readonly string[]) => words.join(" "),
        asOf,
        day: true,
      },
    ]),
  ];
};

/**
 * `answered` with every `words` (markers or twins, and their prefixes) in
 * its pack's `notFound` written as its place in the list: the question's
 * own words, echoed back, so a pack asked of the markers compares with
 * one asked of their twins. Nothing else of the answer is touched: a
 * marker anywhere else is still found.
 */
export const echoesHidden = (
  answered: Answer,
  words: readonly string[]
): Answer => {
  const { got } = answered;
  if (
    !("value" in got) ||
    typeof got.value !== "object" ||
    got.value === null
  ) {
    return answered;
  }
  const value: object = got.value;
  const notFound: unknown = Reflect.get(value, "notFound");
  if (!Array.isArray(notFound)) {
    return answered;
  }
  const named = [
    ...words.map((word, index) => [word, `{${index}}`] as const),
    ...words.map((word, index) => [word.slice(0, -1), `{${index}-}`] as const),
  ];
  const echoed = notFound.map((entry: unknown) => {
    if (typeof entry !== "string") {
      return entry;
    }
    let text = entry.toLowerCase();
    for (const [word, name] of named) {
      text = text.replaceAll(word, name);
    }
    return text;
  });
  return { ...answered, got: { value: { ...value, notFound: echoed } } };
};

/**
 * Asks `ask` every question of `askedOf`, of the markers (`hidden`) and of
 * their twins (`nothing`), each pair compared by its name. With
 * `byMeaning`, `ask` is core's recall, whose answers but those as of a
 * moment depend on the question's meaning (`Answer.byMeaning`).
 */
export const askedOfMarkers = async (
  probing: Probing,
  moments: readonly Date[],
  ask: (asking: PackAsk) => Promise<unknown>,
  byMeaning = false
): Promise<Answer[]> => {
  const twins = probing.markers.map(twinOf);
  const asked: Answer[] = [];
  for (const { name, text, budget, asOf, day } of askedOf(probing, moments)) {
    for (const [about, words, dayAsked] of [
      ["hidden", probing.markers, markedDayAsked],
      ["nothing", twins, absentDayAsked],
    ] as const) {
      const asking: PackAsk = {
        question:
          day === true
            ? `${text(words)} ${dayAsked.day} ${dayAsked.month} ${dayAsked.year}`
            : text(words),
        budget: { tokens: budget ?? recallBudgetMax },
        ...(asOf === undefined ? {} : { asOf }),
      };
      // oxlint-disable-next-line no-await-in-loop -- one question at a time
      const answered = await answer(
        `${name}${about === "nothing" ? ", of twins" : ""}`,
        async () => await ask(asking),
        about,
        name
      );
      asked.push(
        echoesHidden(
          byMeaning && asOf === undefined
            ? { ...answered, byMeaning: true }
            : answered,
          day === true ? [...words, dayAsked.month] : words
        )
      );
    }
  }
  return asked;
};

/**
 * The moments a probe asks as of: before anything was added, the
 * reader's own (`Probing.moments`: when a marked version was current and
 * the reader among its readers), and now.
 */
export const momentsOf = (probing: Probing): Date[] => [
  new Date(0),
  ...(probing.moments ?? []),
  new Date(),
];
