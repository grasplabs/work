import type {
  Cite,
  Playbook,
  Reply,
  Rule,
  RuleChange,
  Sentence,
} from "./teammates.ts";

// How a reply is read against what it rests on and how a person's edit
// becomes a line of the playbook. Pure.

/** `{first name}` and the like in `words`, filled in. */
export const fill = (
  words: string,
  fills: Readonly<Record<string, string>>
): string =>
  words.replaceAll(
    /\{(?<name>[^{}]+)\}/gu,
    (whole, name: string) => fills[name] ?? whole
  );

/** The way back: the names and times of one customer's reply as the places they stood in. */
const generalize = (
  words: string,
  fills: Readonly<Record<string, string>>
): string => {
  let text = words;
  // The longest first, so a name never eats into a longer one that holds it.
  for (const [name, value] of Object.entries(fills)
    .filter(([, each]) => each !== "")
    .toSorted(([, a], [, b]) => b.length - a.length)) {
    text = text.replaceAll(value, `{${name}}`);
  }
  return text;
};

const segmenter = new Intl.Segmenter("en", { granularity: "sentence" });

/** The sentences of `text`, line by line, without the room around them. */
export const sentencesOf = (text: string): string[] =>
  text
    .split("\n")
    .flatMap((line) =>
      [...segmenter.segment(line)].map(({ segment }) => segment.trim())
    )
    .filter((sentence) => sentence !== "");

/** One place where a text was changed: what stood there, and what stands there now. */
export interface Edit {
  was: string;
  now: string;
}

/** The sentences `before` and `after` share, in order: their longest common run. */
const sharedOf = (
  before: readonly string[],
  after: readonly string[]
): [number, number][] => {
  const rows = before.length + 1;
  const columns = after.length + 1;
  const best = Array.from({ length: rows }, () =>
    Array.from({ length: columns }, () => 0)
  );
  const at = (row: number, column: number) => best[row]?.[column] ?? 0;
  for (let row = before.length - 1; row >= 0; row -= 1) {
    for (let column = after.length - 1; column >= 0; column -= 1) {
      const line = best[row];
      if (line !== undefined) {
        line[column] =
          before[row] === after[column]
            ? at(row + 1, column + 1) + 1
            : Math.max(at(row + 1, column), at(row, column + 1));
      }
    }
  }
  const shared: [number, number][] = [];
  let [row, column] = [0, 0];
  while (row < before.length && column < after.length) {
    if (before[row] === after[column]) {
      shared.push([row, column]);
      row += 1;
      column += 1;
    } else if (at(row + 1, column) >= at(row, column + 1)) {
      row += 1;
    } else {
      column += 1;
    }
  }
  return shared;
};

/** What a person changed in `before` to make it `after`, a sentence at a time. */
export const editsOf = (before: string, after: string): Edit[] => {
  const [old, next] = [sentencesOf(before), sentencesOf(after)];
  const edits: Edit[] = [];
  let [row, column] = [0, 0];
  for (const [sameRow, sameColumn] of [
    ...sharedOf(old, next),
    [old.length, next.length] as const,
  ]) {
    const was = old.slice(row, sameRow);
    const now = next.slice(column, sameColumn);
    // As many out as in: each was changed where it stood.
    if (was.length === now.length) {
      edits.push(
        ...was.map((sentence, index) => ({
          was: sentence,
          now: now[index] ?? "",
        }))
      );
    } else {
      edits.push({ was: was.join(" "), now: now.join(" ") });
    }
    row = sameRow + 1;
    column = sameColumn + 1;
  }
  return edits;
};

/** A rule as the line it is in its playbook. */
export const ruleLine = ({ text, phrase }: Rule): string =>
  phrase === undefined || phrase === "" ? text : `${text}: “${phrase}”`;

/** A change to words nobody named a line for: what to write now, and in place of what. */
const unnamed = (was: string, phrase: string): Omit<Rule, "id" | "since"> => {
  if (was === "") {
    return { text: "Say before the last line", phrase };
  }
  return phrase === ""
    ? { text: `Leave out “${was}”` }
    : { text: `In place of “${was}”, write`, phrase };
};

/** What a playbook would say from now on, had the person's edits been its own words. */
export const lessonsOf = (
  reply: Reply,
  edited: string,
  playbook: Playbook
): RuleChange[] => {
  const since = playbook.version + 1;
  return editsOf(reply.text, edited).map(({ was, now }, index) => {
    const sentence = reply.sentences.find(({ text }) => was.includes(text));
    const phrase = generalize(now, reply.fills);
    if (sentence === undefined) {
      return {
        before: undefined,
        after: {
          id: `added-${since}-${index}`,
          ...unnamed(was, phrase),
          since,
        },
      };
    }
    const { key, about } = sentence;
    const before = playbook.rules.find(({ id }) => id === key);
    const named =
      before?.phrase === undefined || before.phrase === ""
        ? `About ${about}, write`
        : before.text;
    return {
      before,
      after: {
        id: key,
        text: now === "" ? `Leave out the line about ${about}` : named,
        phrase,
        since,
      },
    };
  });
};

/** A playbook with `changes` in it, one version on. */
export const learned = (
  playbook: Playbook,
  changes: readonly RuleChange[],
  { at, by }: { at: string; by: string }
): Playbook => {
  const changed = new Map(changes.map(({ after }) => [after.id, after]));
  const known = new Set(playbook.rules.map(({ id }) => id));
  const version = playbook.version + 1;
  return {
    ...playbook,
    version,
    rules: [
      ...playbook.rules.map((rule) => changed.get(rule.id) ?? rule),
      ...changes.flatMap(({ after }) => (known.has(after.id) ? [] : [after])),
    ],
    history: [
      {
        number: version,
        at,
        by,
        changes,
      },
      ...playbook.history,
    ],
  };
};

/** A sentence as a playbook or a fact gives it, before it is filled in. */
export interface Template {
  key: string;
  about: string;
  words: string;
}

/** The line of every reply that a person's own additions stand before. */
export const closing = "close";

/**
 * The reply that `paragraphs` make by `playbook`: its own words for a
 * sentence come before the sentence's, one it leaves out is left out, and
 * what it was told to add stands before the last line.
 */
export const write = (
  paragraphs: readonly (readonly Template[])[],
  playbook: Playbook,
  { fills, cites }: Pick<Reply, "cites" | "fills">
): Reply => {
  const added: Template[] = playbook.rules
    .filter(({ id, phrase }) => id.startsWith("added-") && phrase !== undefined)
    .map(({ id, phrase = "" }) => ({
      key: id,
      about: "what you added",
      words: phrase,
    }));
  const said = paragraphs
    .map((paragraph): Sentence[] =>
      (paragraph.some(({ key }) => key === closing)
        ? [...added, ...paragraph]
        : paragraph
      )
        .map(({ key, about, words }) => ({
          key,
          about,
          text: fill(
            playbook.rules.find(({ id }) => id === key)?.phrase ?? words,
            fills
          ),
        }))
        .filter(({ text }) => text !== "")
    )
    .filter((paragraph) => paragraph.length > 0);
  return {
    text: said
      .map((paragraph) => paragraph.map(({ text }) => text).join(" "))
      .join("\n\n"),
    sentences: said.flat(),
    cites,
    fills,
  };
};

/** A run of a reply's words, and what it rests on where it rests on something. */
export interface Run {
  /** Where it starts in the reply. */
  at: number;
  text: string;
  cite: Cite | undefined;
}

/** `text` in runs, those that rest on one of `cites` apart. Words edited away are simply not there. */
export const runsOf = (text: string, cites: readonly Cite[]): Run[] => {
  const found = cites
    .map((cite) => ({ cite, at: text.indexOf(cite.words) }))
    .filter(({ at, cite }) => at !== -1 && cite.words !== "")
    .toSorted((a, b) => a.at - b.at);
  const runs: Run[] = [];
  let from = 0;
  for (const { cite, at } of found) {
    if (at >= from) {
      const end = at + cite.words.length;
      runs.push(
        { at: from, text: text.slice(from, at), cite: undefined },
        { at, text: text.slice(at, end), cite }
      );
      from = end;
    }
  }
  return [
    ...runs,
    { at: from, text: text.slice(from), cite: undefined },
  ].filter((run) => run.text !== "");
};
