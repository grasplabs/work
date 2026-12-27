// Someone's words as Markdown shows them and never reads them: what every
// export and every page that puts such words between Markdown goes through.

/**
 * A bare address as a GFM reader links it (on a host without `_`), the
 * start of any other, or what Markdown reads as markup or an entity
 * anywhere in a line.
 */
const addressOrMarkup =
  /(?<![a-z0-9])(?:https?:\/\/|www\.)[\p{L}\p{N}.-]{1,253}(?![\p{L}\p{N}_-])[^\s<>]*|https?:(?=\/\/)|www\.|[\\`*_[\]<>#!|~]|&(?=#?[a-z0-9]{1,32};)/giu;
/** What Markdown reads as markup or an entity anywhere in a line. */
const markup = /[\\`*_[\]<>#!|~]|&(?=#?[a-z0-9]{1,32};)/giu;
/** An address, and what closes around it rather than being its end: `**https://…**.` */
const addressAndEnd =
  /^(?<address>.*[^`*\]|.,:;!?'")])(?<end>[`*\]|.,:;!?'")]*)$/u;
/** Each mark there as an entity, which a GFM reader leaves out of the link, as it doesn't a backslash. */
const closingMarks: Readonly<Record<string, string>> = {
  "`": "&grave;",
  "*": "&ast;",
  "]": "&rsqb;",
  "|": "&vert;",
};
/** What would open a link, code or emphasis within an address, or end a table's cell. */
const markupInAddress = /[\\`*[\]|]/gu;
/** An ASCII character as an address writes it, `*` too, which `encodeURIComponent` leaves. */
const percentEncoded = (character: string): string =>
  `%${(character.codePointAt(0) ?? 0).toString(16).toUpperCase()}`;
/** The start of an address no reader links: its last character escaped, so none takes the escapes after it for a part of one. */
const addressStart = /^(?:https?:|www\.)$/iu;
/**
 * A bare address that leads where it did, and what closes around it, as
 * text. `cutShort` where a `<` or `>` follows, whose backslash a reader
 * would take for a part of it: the address then stands in brackets of its
 * own, which one that starts with `www.` can't, so that is no link.
 */
const escapedAddress = (found: string, cutShort: boolean): string => {
  let { address = found, end = "" } = addressAndEnd.exec(found)?.groups ?? {};
  // A bracket the address opened itself is its own: `…?rows=[1]`.
  if (
    end.startsWith("]") &&
    address.split("[").length > address.split("]").length
  ) {
    address += "]";
    end = end.slice(1);
  }
  if (cutShort && /^www/iu.test(address)) {
    return found.replaceAll(markup, "\\$&").replace(".", String.raw`\.`);
  }
  const encoded = address.replaceAll(markupInAddress, percentEncoded);
  return (
    (cutShort ? `<${encoded}>` : encoded) +
    end.replaceAll(/[`*\]|]/gu, (mark) => closingMarks[mark] ?? mark)
  );
};
/** What Markdown reads as a list, or as the line under a heading, when a line starts with it. */
const blockStart = /^(?<indent>[ \t]*)(?<mark>[+=-])/gmu;
/** A numbered list item at a line's start: "1." or "1)". */
const orderedStart = /^(?<number>[ \t]*\d+)(?<mark>[.)])/gmu;

/**
 * `text` with every character escaped that would make it a link, an
 * image, emphasis, HTML or a block: a name such as `![](https://…)` stays
 * a name, and nothing it names is ever loaded. A bare address has
 * them percent-encoded, as a GFM reader takes a backslash for a part of
 * it: it leads where it did, and shows exactly where, with no
 * label to hide another address.
 */
export const escapeMarkdown = (text: string): string =>
  text
    .replaceAll(addressOrMarkup, (found, at: number) =>
      found.length === 1 || addressStart.test(found)
        ? `${found.slice(0, -1)}\\${found.slice(-1)}`
        : escapedAddress(
            found,
            ["<", ">"].includes(text[at + found.length] ?? "")
          )
    )
    .replaceAll(blockStart, "$<indent>\\$<mark>")
    .replaceAll(orderedStart, "$<number>\\$<mark>");

/** `text` with every run of white space, a line break too, as one space. */
export const oneLine = (text: string): string =>
  text.replaceAll(/\s+/gu, " ").trim();

/** `text` for one line, a heading's or a list item's: its line breaks as spaces, then escaped. */
export const escapedLine = (text: string): string =>
  escapeMarkdown(oneLine(text));

/** `text` as a link's label, on one line: an address in it is words like any other, as no reader links one there. */
export const escapedLabel = (text: string): string =>
  oneLine(text).replaceAll(markup, "\\$&");
