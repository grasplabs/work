import type { InterviewFact } from "@grasp-os/shared/interview-links";
import type { StephenTurn } from "@grasp-os/shared/interview-turn";

import { summaryArt } from "./summary-art.ts";
import type { SummaryArt } from "./summary-art.ts";
import { introducesSummary } from "./summary-words.ts";

// His summary as points: where each begins and ends in what he said, and
// what of the facts he wrote down a point stands for, so a point they put
// right or take out on the page (summary.tsx) is put right or taken out
// there too. Pure, for the page and the conversation (loop.ts).

/** A sentence that leads in before the summary itself is short; one this long is the summary. */
const leadInChars = 45;

/** Where the sentences of `text` begin, in order. */
const sentenceStarts = (text: string): number[] => {
  const starts = [0];
  for (const match of text.matchAll(/[.!?…]\s+(?=\S)/gu)) {
    starts.push(match.index + match[0].length);
  }
  return starts;
};

/** Only a thanks may precede the sentence introducing the summary. */
const thanks =
  /^(?:thanks|thank you|dank je(?:wel)?|bedankt|danke|vielen dank|merci|gracias)\b/iu;

/**
 * The summary as he says it, cut where it shows: a lead-in that only says a summary follows (with
 * the thanks he may say before it), and a point for each sentence after it, each with where it
 * starts in `text`. A long thanks first ("Thanks Jakob, that was a really clear picture. Here's
 * your summary.") stood as two points to agree to (2026-12-04, 12-10).
 */
export const summaryPoints = (
  text: string
): {
  lead: { start: number; end: number } | null;
  points: { start: number; end: number }[];
} => {
  const starts = sentenceStarts(text);
  const sentences = starts.map((start, at) => ({
    start,
    end: starts[at + 1] ?? text.length,
  }));
  const [first, second] = sentences;
  if (first && second) {
    const opening = text.slice(first.start, first.end).trim();
    if (introducesSummary.test(opening)) {
      return { lead: first, points: sentences.slice(1) };
    }
    if (
      sentences.length > 2 &&
      thanks.test(opening) &&
      introducesSummary.test(text.slice(second.start, second.end).trim())
    ) {
      return {
        lead: { start: first.start, end: second.end },
        points: sentences.slice(2),
      };
    }
  }
  return { lead: null, points: sentences };
};

/**
 * Where the summary in his line begins and ends: past the short sentences
 * he leads in with, and before the question he ends on.
 */
export const summaryIn = (line: string): { from: number; to: number } => {
  const starts = sentenceStarts(line);
  let from = 0;
  for (const [at, start] of starts.entries()) {
    const next = starts[at + 1] ?? line.length;
    if (next - start >= leadInChars || next === line.length) {
      from = start;
      break;
    }
  }
  let to = line.length;
  const last = starts.at(-1) ?? 0;
  if (last > from && line.trimEnd().endsWith("?")) {
    to = last;
  }
  return { from, to };
};

/** A point of his summary as it stands on its card: theirs to change once he has said it. */
interface PointWords {
  id: string;
  text: string;
}

export interface SummaryPoint extends PointWords {
  art: SummaryArt;
  /**
   * Every fact is out, and this one stays only so the summary is never empty: it stands for
   * nothing, and goes as soon as something is written down.
   */
  gone?: true;
}

/** The points of the summary in `line`, as they stand once he has said it; `round` tells this saying's apart. */
export const pointsOf = (line: string, round: number): SummaryPoint[] => {
  const { from, to } = summaryIn(line);
  const text = line.slice(from, to).trim();
  return summaryArt(
    summaryPoints(text).points.map(({ start, end }) => ({
      id: `${round}-${start}`,
      text: text.slice(start, end).trim(),
    }))
  );
};

/** A fact says at least this much, in letters and digits: "3 uur" does, "ok" does not. */
const leastSaid = 4;

/**
 * What fingers leave on a keyboard and no word of the interview's languages holds: three neighbours
 * on its middle or bottom row with no vowel among them, or five on its top row ("property" has four
 * of those, "hoofdstuk" ends on "fds" turned round, so neither counts).
 */
const mashed =
  /sdf|dfg|fgh|ghj|hjk|jkl|lkj|kjh|jhg|hgf|gfd|sfd|fdg|zxc|xcv|cvb|vbn|mnb|bvc|vcx|cxz|qwert|werty|ertyu|rtyui|tyuio|yuiop|azert|zerty|wertz|ertzu|poiuy|oiuyt|iuytr|uytre|ytrew/u;

/** More consonants in a row than even "Geschichtsschreibung" has, its "ch" and "sch" each one sound. */
const crowded = /[bcdfghjklmnpqrstvwxz]{6}/u;

type Wordlike = "word" | "unsure" | "mashed";

/** Whether `word` can be one. A short one without a vowel may be "btw" as well as a slip. */
const wordlike = (word: string): Wordlike => {
  const plain = word.normalize("NFD").replaceAll(/\p{M}/gu, "").toLowerCase();
  if (plain.length === 1) {
    return "unsure";
  }
  if (new Set(plain).size === 1 || mashed.test(plain)) {
    return "mashed";
  }
  // Another script has vowels of its own, or writes none.
  if (!/^\p{Script=Latin}+$/u.test(plain)) {
    return "word";
  }
  if (!/[aeiouyœæø]/u.test(plain)) {
    if (plain.length > 5) {
      return "mashed";
    }
    return word === word.toUpperCase() ? "word" : "unsure";
  }
  return crowded.test(plain.replaceAll(/sch|ch|st|ng|pf/gu, "s"))
    ? "mashed"
    : "word";
};

/**
 * Whether `text` can be a point of someone's work at all, in any of the interview's languages. It
 * only turns away what no one could mean: nothing, signs or figures alone, a letter held down, keys
 * hit at random. What it can't tell it takes: a real answer refused is worse than an odd one kept.
 */
export const isSensiblePoint = (text: string): boolean => {
  const said = text.match(/[\p{L}\p{N}]/gu) ?? [];
  const letters: Record<Wordlike, number> = { word: 0, unsure: 0, mashed: 0 };
  for (const [word] of text.matchAll(/[\p{L}\p{M}]+/gu)) {
    letters[wordlike(word)] += word.length;
  }
  return (
    said.length >= leastSaid &&
    letters.word > 0 &&
    letters.word >= letters.mashed
  );
};

const wordsIn = (text: string): Set<string> =>
  new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu));

/** How much of a fact's words a point holds before it stands for that fact. */
const heldBy = 0.5;

/**
 * The facts each point stands for, by their place in `facts`. He sums up in
 * his own words, often a few facts in one sentence, so a fact is under the
 * one point that holds most of its words, a word counting for less the more
 * sentences it is in ("you" for next to nothing). One no point holds enough
 * of is under none, rather than under the wrong one; only when there are as
 * many points as facts are those left over taken in order.
 */
const factsByPoint = (
  points: readonly PointWords[],
  facts: readonly InterviewFact[]
): InterviewFact[][] => {
  const inPoints = points.map(({ text }) => wordsIn(text));
  const inFacts = facts.map(({ text }) => wordsIn(text));
  const texts = [...inPoints, ...inFacts];
  const under = points.map((): InterviewFact[] => []);
  const over: InterviewFact[] = [];
  for (const [at, fact] of facts.entries()) {
    const weighed = [...(inFacts[at] ?? [])].map((word) => ({
      word,
      weight: 1 / texts.filter((each) => each.has(word)).length,
    }));
    const sum = (of: typeof weighed): number =>
      of.reduce((total, { weight }) => total + weight, 0);
    const most = sum(weighed);
    const shares = inPoints.map(
      (held) => sum(weighed.filter(({ word }) => held.has(word))) / most
    );
    const best = Math.max(...shares);
    (best >= heldBy ? under[shares.indexOf(best)] : over)?.push(fact);
  }
  const bare = under.filter((held) => held.length === 0);
  if (points.length === facts.length && bare.length === over.length) {
    for (const [at, held] of bare.entries()) {
      held.push(...over.slice(at, at + 1));
    }
  }
  return under;
};

/** What a point they changed on the page changes in what he wrote down. */
export interface PointChange {
  /** The facts the point stood for, as they were. */
  held: InterviewFact[];
  changes: StephenTurn["changes"];
  /** Their words, when he had written down nothing the point stood for. */
  added: string | null;
}

/**
 * The point `at` now says `text`, or is taken out (null). Taken out, every
 * fact it stood for goes with it. Put right, the first fact it no longer
 * says as it was takes their words, and any other it no longer says is out,
 * so nothing they corrected is agreed to; a fact it still says stays.
 */
export const pointChange = (
  points: readonly PointWords[],
  at: number,
  text: string | null,
  facts: readonly InterviewFact[]
): PointChange => {
  const held = factsByPoint(points, facts)[at] ?? [];
  if (text === null) {
    return {
      held,
      changes: held.map(({ id }) => ({ id, text: null, record: null })),
      added: null,
    };
  }
  const was = wordsIn(points[at]?.text ?? "");
  const now = wordsIn(text);
  const stale = held.filter(({ text: fact }) =>
    [...wordsIn(fact)].some((word) => was.has(word) && !now.has(word))
  );
  const [first, ...rest] = stale.length > 0 ? stale : held.slice(0, 1);
  return {
    held,
    changes:
      first === undefined
        ? []
        : [
            { id: first.id, text, record: text },
            ...rest.map(({ id }) => ({ id, text: null, record: null })),
          ],
    added: first === undefined ? text : null,
  };
};

/** The words of a sentence, in order, without how it ends. */
const wordsInTurn = (text: string): string[] =>
  text.replace(/[\s.!?…]+$/u, "").split(/\s+/u);

/**
 * `sentence` with what changed from `was` to `now` changed in it, and the rest of it as he said it:
 * "…then you send it to Sam, who…" when Sam is Kim now. Null when what changed is not in it, in
 * those words and once: then only the fact itself says it for certain.
 */
const reworded = (
  sentence: string,
  was: string,
  now: string
): string | null => {
  const from = wordsInTurn(was);
  const to = wordsInTurn(now);
  while (from.length > 0 && from[0] === to[0]) {
    from.shift();
    to.shift();
  }
  while (from.length > 0 && from.at(-1) === to.at(-1)) {
    from.pop();
    to.pop();
  }
  const gone = from.join(" ");
  const parts = sentence.split(gone);
  const [before, after] = parts;
  return gone.length < 3 ||
    to.length === 0 ||
    parts.length !== 2 ||
    before === undefined ||
    after === undefined ||
    /[\p{L}\p{N}]$/u.test(before) ||
    /^[\p{L}\p{N}]/u.test(after)
    ? null
    : `${before}${to.join(" ")}${after}`;
};

/**
 * The points once he changed what he wrote down, from the facts `was` to `now`: the point a
 * changed fact is under says it as it is now, and one that stood for nothing else than what is out
 * goes. A fact under none of them that is new, or says something else now, is a point of its own at
 * the end, if `adding`. With no point left, every fact still in is one; with no fact left either,
 * the first point stays, as `gone`, until the next note has something to put in its place.
 */
export const pointsAfterNote = (
  points: readonly SummaryPoint[],
  was: readonly InterviewFact[],
  now: readonly InterviewFact[],
  adding: boolean
): SummaryPoint[] => {
  const textNow = new Map(now.map(({ id, text }) => [id, text]));
  const standing = points.filter(({ gone }) => gone !== true);
  const under = factsByPoint(standing, was);
  const kept = standing.flatMap((point, at) => {
    const held = under[at] ?? [];
    const changed = held.filter(({ id, text }) => textNow.get(id) !== text);
    const left = held.flatMap(({ id }) => textNow.get(id) ?? []);
    if (changed.length === 0) {
      return [point];
    }
    if (left.length === 0) {
      return [];
    }
    let said: string | null = point.text;
    for (const { id, text } of changed) {
      const next = textNow.get(id);
      said =
        said === null || next === undefined ? null : reworded(said, text, next);
    }
    return [{ ...point, text: said ?? left.join(" ") }];
  });
  const shown = new Set(under.flat().map(({ id }) => id));
  const before = new Map(was.map(({ id, text }) => [id, text]));
  const next = [...kept];
  for (const { id, text } of now) {
    if (
      kept.length === 0 ||
      (adding && !shown.has(id) && before.get(id) !== text)
    ) {
      next.push(...summaryArt([...next, { id, text }]).slice(-1));
    }
  }
  return next.length === 0
    ? points.slice(0, 1).map((point) => ({ ...point, gone: true }))
    : next;
};
