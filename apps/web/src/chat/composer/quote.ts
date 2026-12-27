// Words the person asks about that aren't their own: of an answer, picked in
// the thread (chat/thread/quote-selection.tsx), or of a card on Home. They go
// with the question in its own text, at its start, as a Markdown quote and a
// blank line, so the draft that keeps the question keeps them, core stores them
// with it and the model reads what "this" is. The box and the person's bubble
// show them apart from the words, as one quiet line (quoted.tsx), never as
// marks. Nothing in such a line counts as typed by the person (core's
// chat-addresses.ts).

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

/** `words` under `quotes`, as a question carries them, all in one; the words alone without any. */
export const withQuote = (
  words: string,
  ...quotes: (string | undefined)[]
): string => {
  const quote = quotes.filter((each) => each !== undefined).join("\n\n");
  return quote.trim() === ""
    ? words
    : `${quote
        .trim()
        .split("\n")
        .map((line) => `> ${line}`.trimEnd())
        .join("\n")}\n\n${words}`;
};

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
