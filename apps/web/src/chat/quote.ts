// Words of an answer the person asks about, picked in the thread
// (quote-selection.tsx). They go with the question in its own text, at its
// start, as a Markdown quote and a blank line, so the draft that keeps the
// question keeps them, core stores them with it and the model reads what
// "this" is. The box and the person's bubble show them apart from the
// words, as one quiet line (quoted.tsx), never as marks.

/** The quote a text starts with: lines of `>`, then a blank line. */
const leading = /^(?:>[^\n]*\n)+\n/u;

/** The words quoted at the start of `text`, if any, and the rest, the person's own. */
export const quoteOf = (
  text: string
): { quote: string | undefined; words: string } => {
  const marked = leading.exec(text)?.[0];
  return marked === undefined
    ? { quote: undefined, words: text }
    : {
        quote: marked
          .trimEnd()
          .split("\n")
          .map((line) => line.replace(/^> ?/u, ""))
          .join("\n"),
        words: text.slice(marked.length),
      };
};

/** `words` under `quote`, as a question carries them; the words alone without one. */
export const withQuote = (words: string, quote: string | undefined): string =>
  quote === undefined || quote.trim() === ""
    ? words
    : `${quote
        .trim()
        .split("\n")
        .map((line) => `> ${line}`.trimEnd())
        .join("\n")}\n\n${words}`;

/** How much of a message a reply quotes: its first lines, and no more of them than this. */
const linesQuoted = 3;
const lengthQuoted = 240;

/** The start of `text` a reply to it quotes, cut at a word, with an ellipsis where it goes on. */
export const startOf = (text: string): string => {
  const lines = text.split("\n").filter((line) => line.trim() !== "");
  const first = lines.slice(0, linesQuoted).join("\n");
  if (first.length > lengthQuoted) {
    return `${first.slice(0, lengthQuoted).replace(/\s+\S*$/u, "")}…`;
  }
  return lines.length > linesQuoted ? `${first}…` : first;
};
