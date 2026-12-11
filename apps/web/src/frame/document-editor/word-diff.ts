import { diffWordsWithSpace } from "diff";

// What Grasp's rewrite changed, word by word, for the inline diff
// (ai-diff.tsx): the words kept, those taken out and those put in, in
// reading order. jsdiff's word diff (the `diff` package Damsko's
// DiffViewer diffs with) finds the longest run of words both share; the
// spaces between words count as words, so what is shown reads back as
// either text exactly.

/** One run of the diff: words both texts have, or only the old (`removed`) or the new (`added`). */
export interface WordDiffPart {
  kind: "same" | "removed" | "added";
  text: string;
}

/**
 * The word diff from `before` to `after`, neighbouring runs of one kind
 * joined: the `same` and `removed` runs read back as `before`, the
 * `same` and `added` runs as `after`.
 */
export const wordDiff = (before: string, after: string): WordDiffPart[] => {
  const parts: WordDiffPart[] = [];
  for (const change of diffWordsWithSpace(before, after)) {
    if (change.value === "") {
      continue;
    }
    let kind: WordDiffPart["kind"] = "same";
    if (change.added) {
      kind = "added";
    } else if (change.removed) {
      kind = "removed";
    }
    const last = parts.at(-1);
    if (last?.kind === kind) {
      last.text += change.value;
    } else {
      parts.push({ kind, text: change.value });
    }
  }
  return parts;
};

/** The text a diff's parts read as on one side: `before` without its added runs, `after` without its removed. */
export const sideOf = (
  parts: readonly WordDiffPart[],
  side: "before" | "after"
): string =>
  parts
    .filter(({ kind }) => kind !== (side === "before" ? "added" : "removed"))
    .map(({ text }) => text)
    .join("");
