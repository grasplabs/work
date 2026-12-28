import { lazy } from "./lazy.ts";

// What a connection's service said in reporting that its tool failed
// (`connect.action_failed`'s `details.output`): one cut, for the chat's
// agent (core's chat/assistant/connections.ts), a confirmation core answers the
// page (connections/held-actions/pending-actions.ts) and the page that shows it
// (apps/web errors/error-words.ts). Enough for its reason, never a flood, and
// never more work than the cut keeps.

/** Most characters of it that reach the model and the person. */
export const serviceWordsMaxChars = 800;

/**
 * Most UTF-16 units those characters may take: one character can be a
 * letter with any number of marks on it, so characters alone bound nothing.
 */
export const serviceWordsMaxUnits = serviceWordsMaxChars * 4;

/**
 * The longest `details.output` core sends of a cut text: the cut as a JSON
 * string, each unit escaped as `\uXXXX` at most, its "…" and quotes
 * included. A page reads no further.
 */
export const serviceOutputMaxUnits = (serviceWordsMaxUnits + 1) * 6 + 2;

// On first use: making the first segmenter of a kind loads its break rules.
const characters = lazy(
  () => new Intl.Segmenter(undefined, { granularity: "grapheme" })
);

/**
 * `text` past {@link serviceWordsMaxChars} characters or
 * {@link serviceWordsMaxUnits} units cut, with "…", never inside a
 * character. Only its first units, one past the limit, are segmented:
 * a character that runs on past the limit is cut whole either way.
 */
export const cutServiceWords = (text: string): string => {
  const head = text.slice(0, serviceWordsMaxUnits + 1);
  let kept = 0;
  for (const { index, segment } of characters().segment(head)) {
    if (
      kept === serviceWordsMaxChars ||
      index + segment.length > serviceWordsMaxUnits
    ) {
      return `${text.slice(0, index)}…`;
    }
    kept += 1;
  }
  return text;
};

/**
 * What `output` says, as plain text, cut (`cutServiceWords`): a JSON
 * string as itself, any other JSON value as its JSON, anything else as it
 * is; none when what would be shown of it is only blanks.
 */
export const serviceWordsOf = (output: string): string | undefined => {
  let said: unknown = output;
  try {
    said = JSON.parse(output);
  } catch {
    // Not JSON: its words as they are, cut like any.
  }
  const text = typeof said === "string" ? said : JSON.stringify(said);
  if (text.slice(0, serviceWordsMaxUnits).trim() === "") {
    return undefined;
  }
  return cutServiceWords(text);
};
