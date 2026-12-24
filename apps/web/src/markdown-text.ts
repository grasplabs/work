// Someone's words as Markdown shows them and never reads them: what every
// export and every page that puts such words between Markdown goes through.

/** A bare address as a GFM reader links it, or what Markdown reads as markup or an entity anywhere in a line. */
const addressOrMarkup =
  /(?:https?:\/\/|www\.)[^\s<]+|[\\`*_[\]<>#!|~]|&(?=#?[a-z0-9]{1,32};)/giu;
/** What would open a link, code or emphasis within an address too, or end a table's cell. */
const markupInAddress = /[\\`*[\]|]/gu;
/** An ASCII character as an address writes it, `*` too, which `encodeURIComponent` leaves. */
const percentEncoded = (character: string): string =>
  `%${(character.codePointAt(0) ?? 0).toString(16).toUpperCase()}`;
/** What Markdown reads as a list, or as the line under a heading, when a line starts with it. */
const blockStart = /^(?<indent>[ \t]*)(?<mark>[+=-])/gmu;
/** A numbered list item at a line's start: "1." or "1)". */
const orderedStart = /^(?<number>[ \t]*\d+)(?<mark>[.)])/gmu;

/**
 * `text` with every character escaped that would make it a link, an
 * image, emphasis, HTML or a block: a name such as `![](https://…)` stays
 * a name, and nothing it names is ever loaded. A bare address has
 * them percent-encoded instead, as a GFM reader takes a backslash for a
 * part of it: it leads where it did, and shows exactly where, with no
 * label to hide another address.
 */
export const escapeMarkdown = (text: string): string =>
  text
    .replaceAll(addressOrMarkup, (found) =>
      found.length === 1
        ? `\\${found}`
        : found.replaceAll(markupInAddress, percentEncoded)
    )
    .replaceAll(blockStart, "$<indent>\\$<mark>")
    .replaceAll(orderedStart, "$<number>\\$<mark>");

/** `text` for one line, a heading's or a list item's: its line breaks as spaces, then escaped. */
export const escapedLine = (text: string): string =>
  escapeMarkdown(text.replaceAll(/\s+/gu, " ").trim());
