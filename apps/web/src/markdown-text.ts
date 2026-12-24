// Someone's words as Markdown shows them and never reads them: what every
// export and every page that puts such words between Markdown goes through.

/** A bare address as a GFM reader links it, or a character Markdown reads as markup anywhere in a line. */
const addressOrMarkup = /(?:https?:\/\/|www\.)[^\s<]+|[\\`*_[\]<>#|~]/giu;
/** What is escaped within an address too, so it can't open a link of its own or end a table's cell. */
const markupInAddress = /[\\`*[\]|]/gu;
/** An entity, which a reader would show as the character it names. */
const entityStart = /&(?=#?[a-z0-9]{1,32};)/giu;
/** What Markdown reads as a list, or as the line under a heading, when a line starts with it. */
const blockStart = /^(?<indent>[ \t]*)(?<mark>[+=-])/gmu;
/** A numbered list item at a line's start: "1." or "1)". */
const orderedStart = /^(?<number>[ \t]*\d+)(?<mark>[.)])/gmu;

/**
 * `text` with every character escaped that would make it a link, an
 * image, emphasis, HTML or a block: a name such as `![](https://…)` stays
 * a name, and nothing it names is ever loaded. A bare address keeps the
 * characters a link needs (`_`, `~`), as a GFM reader takes a backslash
 * for a part of it; such a link shows exactly where it goes, with no label
 * to hide another address.
 */
export const escapeMarkdown = (text: string): string =>
  text
    .replaceAll(addressOrMarkup, (found) =>
      found.length === 1
        ? `\\${found}`
        : found.replaceAll(markupInAddress, "\\$&")
    )
    .replaceAll(entityStart, "\\&")
    .replaceAll(blockStart, "$<indent>\\$<mark>")
    .replaceAll(orderedStart, "$<number>\\$<mark>");

/** `text` for one line, a heading's or a list item's: its line breaks as spaces, then escaped. */
export const escapedLine = (text: string): string =>
  escapeMarkdown(text.replaceAll(/\s+/gu, " ").trim());
