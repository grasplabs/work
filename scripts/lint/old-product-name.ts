/**
 * The product's old names, in text a client or buyer reads: the product is
 * Grasp, never Grasp Work or Grasp OS (GRA-143). Code names keep
 * `grasp-os` (packages, accounts, bindings, routes), which this never
 * matches: it wants the two words apart, as a person writes them. "Work"
 * counts only capitalised, as a name is written, so a sentence where Grasp
 * does the work ("let Grasp work on it") passes. Returns what it found, or
 * `undefined`.
 */
const oldName = /\bgrasp\s+(?:os|work)\b/giu;

/**
 * The same in a source file, where a comment wrapped between the two words
 * starts its next line with its marker (`*`, `//` or `#`).
 */
const oldNameInSource =
  /\bgrasp(?:[^\S\n]*\n[^\S\n]*(?:\*|\/\/|#)[^\S\n]+|\s+)(?:os|work)\b/giu;

/** Whether a match is an old name: "Work" lowercased is a verb. */
const isOldName = (found: string): boolean => !/\swork$/u.test(found);

/**
 * Each time `text` names an old product, with where: across lines too, and
 * in `source` across a comment's lines.
 */
export const findOldProductNames = (
  text: string,
  { source = false }: { source?: boolean } = {}
): { found: string; index: number }[] =>
  [...text.matchAll(source ? oldNameInSource : oldName)]
    .filter((match) => isOldName(match[0]))
    .map((match) => ({ found: match[0], index: match.index }));

export const findOldProductName = (text: string): string | undefined =>
  findOldProductNames(text)[0]?.found;
