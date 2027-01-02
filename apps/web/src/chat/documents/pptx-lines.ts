import type { Run } from "./markdown-runs.ts";

// How the words of a PowerPoint file fall into lines, reckoned letter by
// letter: how high they stand and where they are cut go by the same lines.
// It reckons a little wide, as every program draws the letters in its own way.

/** A line's height, in inches for each point of its size. */
export const lineHeight = 1.2 / 72;

/** The room a letter of a usual width takes, in inches for each point of its size. */
const letterWidth = 0.5 / 72;

/** How many letters of a usual width stand on a line of `across` inches at `size`. */
export const lettersIn = (across: number, size: number): number =>
  across / (letterWidth * size);

/** A letter about twice as wide as the others: of Chinese, Japanese or Korean, or an emoji. A line may end after any. */
const wide = String.raw`[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{Extended_Pictographic}\u3000-\u303F\uFF01-\uFF60]`;
const isWide = new RegExp(wide, "u");
/** What a line is filled with, one after another: spaces, a wide letter with what belongs to it, or a word. */
const steps = new RegExp(
  String.raw`\s+|${wide}(?:\u200D${wide}|[\uFE0F\p{M}\p{Emoji_Modifier}])*|(?:(?!${wide})\S)+`,
  "gu"
);

const letters = new Intl.Segmenter(undefined, { granularity: "grapheme" });
/** `text` as the letters a reader sees, each with its marks. */
export const lettersOf = (text: string): string[] =>
  Array.from(letters.segment(text), ({ segment }) => segment);

/** The room one letter takes, in letters of a usual width. */
const letterRoom = (letter: string): number => {
  if (isWide.test(letter)) {
    return 2.2;
  }
  if (/^[MW@%—…]/u.test(letter)) {
    return 1.9;
  }
  if (/^[mw]/u.test(letter)) {
    return 1.65;
  }
  if (/^\p{Lu}/u.test(letter)) {
    return 1.35;
  }
  return /^[\sfijlrt.,:;'’|!()]/u.test(letter) ? 0.75 : 1;
};

const roomOf = (text: string, { bold, code }: Run): number => {
  let room = 0;
  for (const letter of lettersOf(text)) {
    room += code === true && !isWide.test(letter) ? 1.15 : letterRoom(letter);
  }
  return bold === true ? room * 1.06 : room;
};

const looksLike = (one: Run, other: Run): boolean =>
  one.bold === other.bold &&
  one.italic === other.italic &&
  one.strike === other.strike &&
  one.code === other.code &&
  one.link === other.link;

/** Puts `text`, in the look of `run`, at the end of `line`. */
const put = (line: Run[], run: Run, text: string) => {
  const last = line.at(-1);
  if (last !== undefined && looksLike(last, run)) {
    last.text += text;
  } else {
    line.push({ ...run, text });
  }
};

/** `runs` as the lines they fall into where `most` letters of a usual width stand on each. */
export const wrapped = (runs: readonly Run[], most: number): Run[][] => {
  let line: Run[] = [];
  const lines = [line];
  let used = 0;
  const startLine = () => {
    line = [];
    lines.push(line);
    used = 0;
  };
  for (const run of runs) {
    for (const [step] of run.text.matchAll(steps)) {
      const room = roomOf(step, run);
      // The spaces at a line's end take no room.
      if (used > 0 && used + room > most && step.trim() !== "") {
        startLine();
      }
      if (room <= most || step.trim() === "") {
        put(line, run, step);
        used += room;
        continue;
      }
      // A word longer than a line goes on over the next, letter by letter.
      for (const letter of lettersOf(step)) {
        const takes = roomOf(letter, run);
        if (used > 0 && used + takes > most) {
          startLine();
        }
        put(line, run, letter);
        used += takes;
      }
    }
  }
  return lines;
};

/** `lines` that `wrapped` made, as the runs of one text again. */
export const unwrapped = (lines: readonly (readonly Run[])[]): Run[] => {
  const runs: Run[] = [];
  for (const run of lines.flat()) {
    put(runs, run, run.text);
  }
  return runs;
};
