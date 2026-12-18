import {
  appNames,
  conflicts,
  facts,
  gaps,
  sources,
  topics,
  workers,
} from "./fixtures.ts";
import type {
  AppId,
  Audience,
  Conflict,
  Fact,
  Gap,
  Source,
  Standing,
  Topic,
  Worker,
  skills,
} from "./fixtures.ts";

// What `/brain-look` reads from its made-up Brain, and the words it says it
// in: what a topic holds, when, who can read it, and what a search finds.

/** The four views of the Brain. */
export type View = "knowledge" | "sources" | "skills" | "landscape";

/** Where the page is: its view, what is open in it, and the fact opened there. */
export interface Place {
  view: View;
  item?: string | undefined;
  fact?: string | undefined;
}

export const topicOf = (id: string): Topic | undefined =>
  topics.find((topic) => topic.id === id);

const sourceOf = (id: string): Source | undefined =>
  sources.find((source) => source.id === id);

export const workersOf = (ids: readonly string[]): Worker[] =>
  workers.filter(({ id }) => ids.includes(id));

export const factsOf = (topic: string): Fact[] =>
  facts.filter((fact) => fact.topic === topic);

/** What is still unknown about a topic. */
export const gapsOf = (topic: string): Gap[] =>
  gaps.filter(
    (gap) => gap.topic === topic && gap.answeredDaysAgo === undefined
  );

export const conflictsOf = (topic: string): Conflict[] =>
  conflicts.filter((conflict) => conflict.topic === topic);

export const learnedFrom = (source: string): Fact[] =>
  facts.filter((fact) => fact.source === source);

/** The apps a topic's facts came from, the one it owes most to first. */
export const appsOf = (known: readonly Fact[]): AppId[] => {
  const counts = new Map<AppId, number>();
  for (const { source } of known) {
    const app = sourceOf(source)?.app;
    if (app !== undefined) {
      counts.set(app, (counts.get(app) ?? 0) + 1);
    }
  }
  return [...counts.entries()]
    .toSorted(([, a], [, b]) => b - a)
    .map(([app]) => app);
};

const readerWords: Record<Audience, string> = {
  company: "Everyone in Acme",
  you: "Only you",
  Sales: "Sales team",
  Operations: "Operations team",
  Engineering: "Engineering team",
};

export const readersSay = (readers: Audience): string => readerWords[readers];

export const standingSays = (standing: Standing): string => {
  switch (standing.is) {
    case "confirmed": {
      return `Confirmed by ${standing.by}`;
    }
    case "observed": {
      return `Observed by ${standing.by}`;
    }
    case "source": {
      return "From source";
    }
    default: {
      return standing satisfies never;
    }
  }
};

const dayMs = 86_400_000;

/** A day as a row says it: today, yesterday, then its date, with its year once that is another. */
export const daySays = (daysAgo: number, today: Date): string => {
  if (daysAgo <= 0) {
    return "Today";
  }
  if (daysAgo === 1) {
    return "Yesterday";
  }
  const date = new Date(today.getTime() - daysAgo * dayMs);
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    ...(date.getFullYear() === today.getFullYear() ? {} : { year: "numeric" }),
  }).format(date);
};

/** A day within a sentence: only a date keeps its capital. */
export const dayInline = (daysAgo: number, today: Date): string => {
  const day = daySays(daysAgo, today);
  return daysAgo <= 1 ? day.toLowerCase() : day;
};

/** When a source was last read: in minutes, then in hours, then its day. */
export const syncedSays = (minutesAgo: number, today: Date): string => {
  if (minutesAgo < 1) {
    return "just now";
  }
  if (minutesAgo < 60) {
    return `${minutesAgo} min ago`;
  }
  if (minutesAgo < 24 * 60) {
    return `${Math.round(minutesAgo / 60)} h ago`;
  }
  return dayInline(Math.round(minutesAgo / 60 / 24), today);
};

export const countSays = (
  count: number,
  one: string,
  many = `${one}s`
): string => `${count} ${count === 1 ? one : many}`;

const inWords = (text: string): string[] =>
  text
    .toLowerCase()
    .split(/[^\p{L}\p{N}€%#]+/u)
    .filter((word) => word !== "");

/** Words a question starts with. */
const asking = new Set(
  "who what when where why how which whose can could do does did is are was were should will would may".split(
    " "
  )
);

/** Words that carry no subject, left out of what a question looks for. */
const quiet = new Set([
  ...asking,
  ..."a an and at be by for from has have i in it my of on or our that the their them this to we with you your".split(
    " "
  ),
]);

/** Whether what was typed is a question rather than a name to look for. */
export const isQuestion = (query: string): boolean => {
  const words = inWords(query);
  return (
    (query.trim().endsWith("?") && words.length > 0) ||
    (words.length > 2 && asking.has(words[0] ?? ""))
  );
};

/** The words a search looks for: none of the quiet ones, unless there is nothing else. */
const termsOf = (query: string): string[] => {
  const words = inWords(query);
  const telling = words.filter((word) => !quiet.has(word));
  return telling.length === 0 ? words : telling;
};

/** How many of the terms a text has, a word begun counting as the word. */
const matches = (terms: readonly string[], ...texts: string[]): number => {
  const words = texts.flatMap(inWords);
  return terms.filter((term) => words.some((word) => word.startsWith(term)))
    .length;
};

/** The ones that hold at least half of what is looked for, best first. */
const best = <T>(
  all: readonly T[],
  terms: readonly string[],
  textsOf: (each: T) => string[]
): T[] =>
  all
    .map((each) => ({ each, found: matches(terms, ...textsOf(each)) }))
    .filter(({ found }) => found > 0 && found >= terms.length / 2)
    .toSorted((a, b) => b.found - a.found)
    .map(({ each }) => each);

interface Found {
  topics: Topic[];
  facts: Fact[];
  sources: Source[];
}

/** What a search finds, in its three groups. */
export const search = (query: string): Found => {
  const terms = termsOf(query);
  return {
    topics: best(topics, terms, ({ name, line }) => [name, line]).slice(0, 4),
    facts: best(facts, terms, ({ text, quote, topic }) => [
      text,
      quote,
      topicOf(topic)?.name ?? "",
    ]).slice(0, 6),
    sources: best(sources, terms, ({ name, kind, preview }) => [
      name,
      kind,
      preview,
    ]).slice(0, 3),
  };
};

/** Whether a row stays while someone types: every word begun is in it. */
const keeps = (query: string, ...texts: string[]): boolean => {
  const words = inWords(query);
  return matches(words, ...texts) === words.length;
};

/** Whether a topic stays in the list: by its name, its line or what it knows. */
export const topicKeeps = (query: string, topic: Topic): boolean =>
  keeps(
    query,
    topic.name,
    topic.line,
    ...factsOf(topic.id).map(({ text }) => text)
  );

export const sourceKeeps = (query: string, source: Source): boolean =>
  keeps(query, source.name, source.kind, appNames[source.app]);

export const skillKeeps = (
  query: string,
  skill: (typeof skills)[number]
): boolean => keeps(query, skill.name, skill.line);
