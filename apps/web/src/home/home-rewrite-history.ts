import type { Span } from "./home-words-picked.ts";

// What was done to a text, the latest last: keys typed and
// rewrites in one line of steps, so ⌘Z takes back whatever came last and
// never skips one. Pure.

export type Step =
  | {
      kind: "typed";
      before: string;
      /** Whether it put words in or took them out, and where its last key ended. */
      adds: boolean;
      at: number;
    }
  | {
      kind: "rewritten";
      before: string;
      /** The part picked then, and the part that took its place. */
      picked: Span;
      placed: Span;
    };

/** The one stretch in which two texts differ: where it starts, and where it ends in each. */
const stretch = (before: string, after: string) => {
  const shortest = Math.min(before.length, after.length);
  let start = 0;
  while (start < shortest && before[start] === after[start]) {
    start += 1;
  }
  let tail = 0;
  while (
    tail < shortest - start &&
    before[before.length - 1 - tail] === after[after.length - 1 - tail]
  ) {
    tail += 1;
  }
  return { start, was: before.length - tail, is: after.length - tail };
};

/** Where the caret belongs once `after` has become `before` again: the end of what came back. */
export const caretAfterUndo = (before: string, after: string): number =>
  stretch(before, after).was;

/**
 * The steps with this typing added. Keys that go on where the last one
 * ended are one step, a word at a time, as a text field has it.
 */
export const typed = (
  steps: readonly Step[],
  before: string,
  after: string
): readonly Step[] => {
  if (before === after) {
    return steps;
  }
  const { start, was, is } = stretch(before, after);
  const adds = is - start > 0;
  const last = steps.at(-1);
  const put = after.slice(start, is);
  const goesOn =
    last?.kind === "typed" &&
    last.adds === adds &&
    (adds
      ? was === start && last.at === start && /^\S$/u.test(put)
      : was - start === 1 && (last.at === was || last.at === start));
  return goesOn
    ? [...steps.slice(0, -1), { ...last, at: adds ? is : start }]
    : [...steps, { kind: "typed", before, adds, at: adds ? is : start }];
};

export interface Writing {
  revision: string;
  text: string;
  steps: readonly Step[];
  undone: readonly { text: string; step: Step }[];
}
