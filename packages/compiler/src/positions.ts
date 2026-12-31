/**
 * Where an offset of a text is, by line and column. It imports nothing: a
 * standalone definition project (scripts/package-definition/package-definition-lib.ts)
 * carries this very file beside its own check.
 */

/** What ends a line, as JavaScript and TypeScript count lines. */
const lineBreak = /\r\n?|[\n\u2028\u2029]/gu;

/** Where each line of `text` starts, in UTF-16 units. */
export const lineStarts = (text: string): number[] => [
  0,
  ...Array.from(
    text.matchAll(lineBreak),
    ({ index, 0: found }) => index + found.length
  ),
];

/** Where an offset of a text is: a 1-based line and column. */
export interface Position {
  readonly line: number;
  readonly column: number;
}

/** Where each offset (UTF-16) of `text` is. */
export const positionsIn = (text: string): ((offset: number) => Position) => {
  const starts = lineStarts(text);
  return (offset) => {
    const line = starts.findLastIndex((start) => start <= offset);
    return { line: line + 1, column: offset - (starts[line] ?? 0) + 1 };
  };
};
