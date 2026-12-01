import type { InterviewLocale } from "@grasp-os/shared/onboarding";
import { minTeamShown } from "@grasp-os/shared/onboarding";
import type { OpportunityForm } from "@grasp-os/shared/opportunities";
import {
  eurosPerYear,
  mapHourlyCostEur,
  mapHours,
  mapWeeksPerYear,
} from "@grasp-os/shared/opportunity-map";
import type {
  MapAnalysis,
  MapCoverage,
  MapDraft,
} from "@grasp-os/shared/opportunity-map";

// The opportunity map's checks in code (opportunity-map.ts): what no model
// gets the last word on, run on every draft before it is kept. Pure, so
// each rule is tested on its own. A draft with any problem is sent back to
// the writer with the problems; one still with problems after the last
// round is held back, and staff see why.
//
// - What it rests on: every line names the inputs it rests on, by the ids
//   the writer was shown, and an id it wasn't shown is refused.
// - Quotes: words from the kickoff must be in its transcript word for word;
//   words from an opinion, in that opinion's sentence.
// - Nobody's name: no one on the staff list is named, but where the
//   kickoff's own words name them (leadership may be quoted, by the
//   owner's decision of 29 November).
// - No small team: a team under `minTeamShown` is never named; it counts
//   in "other teams", or in the company's totals alone (`foldTeams`).
// - Numbers: every figure is one the inputs hold or the code worked out
//   from them (`allowedNumbers`); a model's own arithmetic is refused.

/** "Other teams", where the teams under five are counted together, in each language the map is written in. */
export const otherTeams: Record<InterviewLocale, string> = {
  en: "Other teams",
  nl: "Overige teams",
  de: "Weitere Teams",
  fr: "Autres équipes",
  es: "Otros equipos",
};

/** A team as the map's input knows it. */
export interface MapTeam {
  id: string;
  name: string;
  /** On the staff list. */
  people: number;
}

/** An opportunity as the writer is shown it. */
export interface MapInputOpportunity {
  /** `opportunity:<routine>`. */
  id: string;
  name: string;
  /** Its team as the map may name it (`foldTeams`); null for the company's totals alone. */
  team: string | null;
  steps: string[];
  casesPerWeek: number | null;
  hoursPerWeek: number | null;
  /**
   * The spread behind `hoursPerWeek`: the lowest and the highest of
   * people's own counts, sized the same way. Null with it.
   */
  hoursRange: { low: number; high: number } | null;
  /**
   * How many people's own counts `hoursPerWeek` rests on; null where a team
   * lead's count of the whole team was used, or there are no hours.
   */
  countFrom: number | null;
  form: OpportunityForm | null;
  /** Systems not yet connected. */
  setup: string[];
  /** Steps a person approves. */
  personApproves: number[];
  /** The App that already covers it, by name. */
  covers: string | null;
}

/** Everything the map is written from: what the company reads of its interviews, and the kickoff. */
export interface MapInput {
  locale: InterviewLocale;
  kickoff: {
    transcript: string;
    /** What the kickoff's reading brought, by field. */
    fields: { field: string; text: string }[];
  };
  /** The teams the map may name, by id, with how many people each has. */
  teams: { id: string; name: string; people: number }[];
  opportunities: MapInputOpportunity[];
  claims: { id: string; team: string | null; kind: string; text: string }[];
  opinions: { id: string; kind: string; text: string }[];
  coverage: MapCoverage;
  /** Everyone on the staff list, whose names never show. */
  names: string[];
  /** The teams under five, whose names never show. */
  smallTeams: string[];
}

/**
 * The name each team may go by on the map, by its id: its own from five
 * people up; the teams under five together as "other teams" while they
 * add up to five; null while even together they are fewer, so they count
 * in the company's totals alone.
 */
export const foldTeams = (
  teams: readonly MapTeam[],
  locale: InterviewLocale
): Map<string, string | null> => {
  const small = teams.filter(({ people }) => people < minTeamShown);
  const together = small.reduce((sum, { people }) => sum + people, 0);
  const smallName = together >= minTeamShown ? otherTeams[locale] : null;
  return new Map(
    teams.map(({ id, name, people }) => [
      id,
      people < minTeamShown ? smallName : name,
    ])
  );
};

/** Text compared for a quote: case, quotation marks and spacing aside. */
const comparable = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replaceAll(/[‘’‚‛]/gu, "'")
    .replaceAll(/[“”„‟]/gu, '"')
    .replaceAll(/[^\p{L}\p{N}']+/gu, " ")
    .trim();

const escaped = (text: string): string =>
  text.replaceAll(/[.*+?^${}()|[\]\\]/gu, "\\$&");

/** The shortest part of someone's name looked for alone: a single letter is an initial, or a word. */
const namePartMin = 2;

/** A small team's name this short is matched as written (case and all): "IT", never "it". */
const teamShortMax = 3;

/** What of a name is looked for, and how. */
interface NameMark {
  word: string;
  /** Any way of case (the whole name), or only as written. */
  caseless: boolean;
  /** Not as the first word of a sentence in a drawn step (a first name alone). */
  midSentence: boolean;
}

/**
 * What of someone's name gives them away: the whole name, any way of
 * case; each part as the staff list writes it, with its capital, so "Bo"
 * and not "bonus" or "bo". A part the list writes in lower case ("van",
 * "de", "ter") is part of a name only inside it, never alone. In a drawn
 * step a first name alone counts only past the start of its sentence: a
 * step starts with its verb, and a verb may be a name ("Mark the invoice
 * as paid"). Anywhere else ("Ingrid leads the review"), and a surname or
 * the whole name in a step too, it counts wherever it is. A short part
 * may still be an ordinary word ("Jan" in January's place): such a draft
 * is sent back, the cheaper mistake.
 */
const nameMarks = (name: string): NameMark[] => {
  const whole = name.trim();
  const parts = whole.split(/\s+/u);
  return [
    { word: whole, caseless: true, midSentence: false },
    ...parts.flatMap((part, at) =>
      part.length < namePartMin || part === part.toLowerCase()
        ? []
        : [
            {
              word: part,
              caseless: false,
              midSentence: at === 0 && parts.length > 1,
            },
          ]
    ),
  ];
};

/** Where a sentence or a line begins: nothing before, or a full stop, a colon or a break and space. */
const sentenceStart = /(?:^|[.!?:;\n])[\s"'‘’“”(]*$/u;

/**
 * Where `text` holds `mark` as a whole word, as it is looked for: the
 * words as written there, or none. In a drawn step (`step`) a first name
 * alone at a sentence's start is its verb.
 */
const markIn = (
  text: string,
  mark: NameMark,
  step = false
): string | undefined =>
  [
    ...text.matchAll(
      new RegExp(
        `(?<![\\p{L}\\p{N}])${escaped(mark.word)}(?![\\p{L}\\p{N}])`,
        mark.caseless ? "giu" : "gu"
      )
    ),
  ].find(
    ({ index }) =>
      !(mark.midSentence && step) || !sentenceStart.test(text.slice(0, index))
  )?.[0];

/** How a small team's name is looked for: a short one as written, a longer one any way of case. */
const teamMark = (team: string): NameMark => ({
  word: team,
  caseless: team.length > teamShortMax,
  midSentence: false,
});

/**
 * A number written in a line: digits with their separators and a decimal,
 * and the word for its scale after it, in the map's languages ("k",
 * "million", "Mio", "miljoen", "bn"), which multiplies it: "€5 million"
 * is five million, never five. Thousands may be set apart by a space, a
 * no-break space or a narrow one ("57 000 €" in French), only in groups
 * of three after one to three digits, so "in 2024 300 people" stays two.
 */
const numberPattern =
  /(?<digits>(?<!\d)\d{1,3}(?:[ \u00A0\u202F]\d{3}(?!\d))+(?:,\d+)?|\d+(?:[.,]\d+)*)(?:\s?(?<scale>k|m|mln|mio|millions?|millionen|miljoen|miljoenen|millones|bn|billions?|mrd|miljard|milliarden?)(?![\p{L}]))?/giu;
const thousands = /^\d{1,3}(?:[.,]\d{3})+$/u;
const spaces = /[ \u00A0\u202F]/gu;
const plainYear = /^20\d\d$/u;

const scaleOf = (scale: string | undefined): number => {
  const word = scale?.toLowerCase();
  if (word === undefined) {
    return 1;
  }
  if (word === "k") {
    return 1000;
  }
  return ["bn", "billion", "billions", "mrd", "miljard"].includes(word) ||
    word.startsWith("milliard")
    ? 1_000_000_000
    : 1_000_000;
};

/** A number as written: its value, and whether it reads as a year (four digits, nothing after). */
interface Written {
  value: number;
  year: boolean;
}

/**
 * The value of digits as written: with both a point and a comma, the last
 * of them is the decimal and the other sets thousands apart ("1.234,5",
 * "1,234.5"); with one of them, it sets thousands apart only in groups of
 * three ("57.000", "57,000"), and is the decimal otherwise ("4,5").
 */
const valueOf = (digits: string): number => {
  const plain = digits.replaceAll(spaces, "");
  if (plain.includes(".") && plain.includes(",")) {
    const decimal = Math.max(plain.lastIndexOf("."), plain.lastIndexOf(","));
    return Number(
      `${plain.slice(0, decimal).replaceAll(/[.,]/gu, "")}.${plain.slice(decimal + 1)}`
    );
  }
  return plain === digits && thousands.test(digits)
    ? Number(digits.replaceAll(/[.,]/gu, ""))
    : Number(plain.replace(",", "."));
};

const writtenIn = (text: string): Written[] =>
  [...text.matchAll(numberPattern)].map((match) => {
    const digits = match.groups?.digits ?? "";
    const scale = match.groups?.scale;
    const value = valueOf(digits);
    return {
      value: value * scaleOf(scale),
      year: scale === undefined && plainYear.test(digits),
    };
  });

/** The numbers `text` writes, as values. */
export const numbersIn = (text: string): number[] =>
  writtenIn(text).map(({ value }) => value);

/** The counts any deck may say without a source: a few of something, a quarter's days, a year. */
const freeNumbers = new Set([
  ...Array.from({ length: 13 }, (_, index) => index),
  30,
  60,
  90,
  100,
  mapHourlyCostEur,
  mapWeeksPerYear,
]);

/** From this size on, a figure may be rounded: within this share of one the inputs hold. */
const roundedFrom = 100;
const roundedShare = 0.05;

/** The hours a week of the three largest opportunities together: the writer is given them, and their share. */
export const topThree = (input: MapInput): number =>
  input.opportunities
    .map(({ hoursPerWeek }) => hoursPerWeek ?? 0)
    .toSorted((one, other) => other - one)
    .slice(0, 3)
    .reduce((sum, hours) => sum + hours, 0);

/** The figures the map may say: those the inputs hold, and those code works out of them. */
export const allowedNumbers = (
  input: MapInput,
  analysis: MapAnalysis
): number[] => {
  const held: number[] = [];
  const hoursAndEuros = (hours: number): void => {
    held.push(mapHours(hours), Math.round(hours), eurosPerYear(hours));
  };
  const byId = new Map(input.opportunities.map((each) => [each.id, each]));
  let total = 0;
  for (const each of input.opportunities) {
    if (each.hoursPerWeek !== null) {
      hoursAndEuros(each.hoursPerWeek);
      total += each.hoursPerWeek;
    }
    if (each.hoursRange !== null) {
      hoursAndEuros(each.hoursRange.low);
      hoursAndEuros(each.hoursRange.high);
    }
    if (each.casesPerWeek !== null) {
      held.push(each.casesPerWeek, Math.round(each.casesPerWeek));
    }
    if (each.countFrom !== null) {
      held.push(each.countFrom);
    }
    held.push(each.steps.length, ...each.personApproves);
  }
  hoursAndEuros(total);
  const top = topThree(input);
  hoursAndEuros(top);
  if (total > 0) {
    held.push(Math.round((top / total) * 100));
  }
  for (const theme of analysis.themes) {
    const hours = theme.opportunities.reduce(
      (sum, id) => sum + (byId.get(id)?.hoursPerWeek ?? 0),
      0
    );
    hoursAndEuros(hours);
    held.push(theme.opportunities.length);
    if (total > 0) {
      held.push(Math.round((hours / total) * 100));
    }
  }
  const { talked, asked, teamsHeard, teams } = input.coverage;
  held.push(
    talked,
    asked,
    teamsHeard,
    teams,
    analysis.themes.length,
    input.opportunities.length
  );
  if (asked > 0) {
    held.push(Math.round((talked / asked) * 100));
  }
  held.push(...input.teams.map(({ people }) => people));
  const texts = [
    input.kickoff.transcript,
    ...input.kickoff.fields.map(({ text }) => text),
    ...input.teams.map(({ name }) => name),
    ...input.opportunities.flatMap(({ name, steps, setup }) => [
      name,
      ...steps,
      ...setup,
    ]),
    ...input.claims.map(({ text }) => text),
    ...input.opinions.map(({ text }) => text),
  ];
  for (const text of texts) {
    held.push(...numbersIn(text));
  }
  return held;
};

/** Whether a figure written is one the map may say. */
const mayBe = ({ value, year }: Written, held: readonly number[]): boolean =>
  freeNumbers.has(value) ||
  year ||
  held.some((one) =>
    value >= roundedFrom
      ? Math.abs(one - value) <= Math.abs(one) * roundedShare
      : one === value
  );

/** A line of the draft, where it stands, and what it rests on. */
interface Line {
  where: string;
  text: string;
  /** Words the kickoff said, which may name its people. */
  kickoffQuote: boolean;
  /** A drawn step or its label, which starts with its verb. */
  step?: boolean;
}

const themeLinesOf = (analysis: MapAnalysis): Line[] =>
  analysis.themes.flatMap((theme, index) => [
    { where: `theme ${index + 1}`, text: theme.title, kickoffQuote: false },
    { where: `theme ${index + 1}`, text: theme.claim, kickoffQuote: false },
  ]);

const draftLinesOf = (draft: MapDraft): Line[] => [
  { where: "the headline", text: draft.headline, kickoffQuote: false },
  ...draft.slides.flatMap((slide, index) => {
    const where = `slide ${index + 1} (${slide.kind})`;
    return [
      { where, text: slide.title, kickoffQuote: false },
      ...slide.points.map(({ text }) => ({ where, text, kickoffQuote: false })),
      ...slide.quotes.map(({ text, from }) => ({
        where,
        text,
        kickoffQuote: from === "kickoff" || from.startsWith("kickoff:"),
      })),
    ];
  }),
];

/** An id as the writer is shown them, written into words leadership reads. */
const idPattern = /\b(?:opportunity|claim|opinion|kickoff|team):[\w-]+/gu;

/** The words of a line without the ids written in them. */
const withoutIds = (text: string): string => text.replaceAll(idPattern, " ");

/**
 * A problem with a draft, said two ways: for staff, where and what kind,
 * never the words, an id or a source the model wrote, for a line may hold
 * what the checks keep out; for the model that wrote it, the same with
 * what it wrote there, which it saw already, so it can put it right.
 */
export interface MapProblem {
  staff: string;
  writer: string;
}

/** A problem as staff read it (`staff`, a sentence), and with `said` for the model. */
const problem = (staff: string, said?: string): MapProblem => ({
  staff,
  writer:
    said === undefined
      ? staff
      : `${staff.replace(/\.$/u, "")}: ${JSON.stringify(said)}.`,
});

/** Ids written into the words, where they belong in the sources. */
const idProblems = (lines: readonly Line[]): MapProblem[] =>
  lines.flatMap(({ where, text }) => {
    const ids = text.match(idPattern);
    return ids === null
      ? []
      : [
          problem(
            `${where} writes an id in its words; ids go in the sources, never in the text.`,
            ids.join(", ")
          ),
        ];
  });

/** The ids the writer was shown, which a line may rest on. */
const sourceIdsOf = (input: MapInput): Set<string> =>
  new Set([
    "coverage",
    "kickoff",
    ...input.kickoff.fields.map(({ field }) => `kickoff:${field}`),
    ...input.opportunities.map(({ id }) => id),
    ...input.claims.map(({ id }) => id),
    ...input.opinions.map(({ id }) => id),
    ...input.teams.map(({ id }) => `team:${id}`),
  ]);

/**
 * What rests on nothing it was shown: an id it made up, a point resting
 * on nothing, a quote from somewhere it wasn't given, or an opportunity
 * in no theme or in more than one (which would count its hours twice).
 * Said for staff and for the model apart (`MapProblem`).
 */
const themeSourceProblems = (
  input: MapInput,
  analysis: MapAnalysis
): MapProblem[] => {
  const problems: MapProblem[] = [];
  const themed = new Map<string, number>();
  for (const [index, theme] of analysis.themes.entries()) {
    for (const id of theme.opportunities) {
      themed.set(id, (themed.get(id) ?? 0) + 1);
      if (!input.opportunities.some((each) => each.id === id)) {
        problems.push(
          problem(
            `theme ${index + 1} names an opportunity it wasn't given.`,
            id
          )
        );
      }
    }
  }
  for (const { id, hoursPerWeek } of input.opportunities) {
    const times = themed.get(id) ?? 0;
    if (times > 1) {
      problems.push(problem(`"${id}" is in ${times} themes; put it in one.`));
    }
    if (times === 0 && hoursPerWeek !== null) {
      problems.push(problem(`"${id}" has hours and is in no theme.`));
    }
  }
  return problems;
};

const slideSourceProblems = (
  input: MapInput,
  draft: MapDraft
): MapProblem[] => {
  const known = sourceIdsOf(input);
  const problems: MapProblem[] = [];
  for (const [index, slide] of draft.slides.entries()) {
    const where = `slide ${index + 1} (${slide.kind})`;
    for (const [at, point] of slide.points.entries()) {
      if (point.sources.length === 0) {
        problems.push(problem(`${where}, point ${at + 1}, rests on nothing.`));
      }
      const unknown = point.sources.filter((one) => !known.has(one));
      if (unknown.length > 0) {
        problems.push(
          problem(
            `${where}, point ${at + 1}, rests on a source it wasn't given.`,
            unknown.join(", ")
          )
        );
      }
    }
  }
  return problems;
};

/** Quotes that aren't what was said. */
const quoteProblems = (input: MapInput, draft: MapDraft): MapProblem[] => {
  const transcript = comparable(input.kickoff.transcript);
  const opinions = new Map(
    input.opinions.map(({ id, text }) => [id, comparable(text)])
  );
  const problems: MapProblem[] = [];
  for (const [index, slide] of draft.slides.entries()) {
    for (const { text, from } of slide.quotes) {
      const said = ` ${comparable(text)} `;
      const fromKickoff = from === "kickoff" || from.startsWith("kickoff:");
      const holds =
        said.trim() !== "" &&
        (fromKickoff
          ? ` ${transcript} `.includes(said)
          : ` ${opinions.get(from) ?? ""} `.includes(said));
      if (!holds) {
        problems.push(
          problem(
            `slide ${index + 1} (${slide.kind}) quotes words its source doesn't say word for word.`,
            from
          )
        );
      }
    }
  }
  return problems;
};

/** Names of people and of small teams, outside the kickoff's own words. */
const nameProblems = (
  input: Pick<MapInput, "names" | "smallTeams">,
  lines: readonly Line[]
): MapProblem[] => {
  const problems: MapProblem[] = [];
  for (const line of lines.filter(({ kickoffQuote }) => !kickoffQuote)) {
    const text = withoutIds(line.text);
    for (const name of input.names) {
      const found = nameMarks(name)
        .map((mark) => markIn(text, mark, line.step))
        .find((one) => one !== undefined);
      if (found !== undefined) {
        problems.push(
          problem(`${line.where} names someone on the staff list.`, found)
        );
      }
    }
    for (const team of input.smallTeams) {
      const found = markIn(text, teamMark(team));
      if (found !== undefined) {
        problems.push(
          problem(
            `${line.where} names a team with fewer than ${minTeamShown} people.`,
            found
          )
        );
      }
    }
  }
  return problems;
};

/** Figures that rest on nothing the inputs hold. */
const numberProblems = (
  input: MapInput,
  analysis: MapAnalysis,
  lines: readonly Line[]
): MapProblem[] => {
  const held = allowedNumbers(input, analysis);
  const problems: MapProblem[] = [];
  for (const line of lines.filter(({ kickoffQuote }) => !kickoffQuote)) {
    for (const written of writtenIn(withoutIds(line.text))) {
      if (!mayBe(written, held)) {
        problems.push(
          problem(
            `${line.where} writes a figure no input holds.`,
            String(written.value)
          )
        );
      }
    }
  }
  return problems;
};

/** The rules a line breaks, wherever it stands. */
const lineProblems = (
  input: MapInput,
  analysis: MapAnalysis,
  lines: readonly Line[]
): MapProblem[] => [
  ...idProblems(lines),
  ...nameProblems(input, lines),
  ...numberProblems(input, analysis, lines),
];

/** A line of text and where it stands, as `privateProblems` reads it. */
export interface PlacedText {
  where: string;
  text: string;
  /** A drawn step or its label, which starts with its verb. */
  step?: boolean;
}

/**
 * Someone on the staff list, or a team under five, named in `lines`: the
 * map's own name check (`nameProblems`), for words that reach staff beside
 * the map, as the deck's drawings do (opportunity-deck.ts). None of them
 * is the kickoff's own words, so none may name anyone. Each problem says
 * where, never the name.
 */
export const privateProblems = (
  input: Pick<MapInput, "names" | "smallTeams">,
  lines: readonly PlacedText[]
): MapProblem[] =>
  nameProblems(
    input,
    lines.map((line) => ({ ...line, kickoffQuote: false }))
  );

/**
 * Every problem with the analyst's themes, each as a sentence the analyst
 * is given to put right (`MapProblem.writer`); none for themes the writer
 * may build on.
 */
export const themeProblems = (
  input: MapInput,
  analysis: MapAnalysis
): MapProblem[] => [
  ...themeSourceProblems(input, analysis),
  ...lineProblems(input, analysis, themeLinesOf(analysis)),
];

/**
 * Every problem with a draft, its themes among them, each as a sentence
 * the writer is given to put right; none for a draft that may be kept.
 */
export const mapProblems = (
  input: MapInput,
  analysis: MapAnalysis,
  draft: MapDraft
): MapProblem[] => [
  ...themeProblems(input, analysis),
  ...slideSourceProblems(input, draft),
  ...quoteProblems(input, draft),
  ...lineProblems(input, analysis, draftLinesOf(draft)),
];
