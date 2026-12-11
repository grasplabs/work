import type { Node as ProseMirrorNode } from "@tiptap/pm/model";

// Where a check's quote stands in the document (ai-checker.tsx). Core
// answers each suggestion as a verbatim piece of the document's Markdown;
// the page underlines it where it is drawn. Its Markdown marks are taken
// off (`**`, `*`, `` ` ``, `==`, a link's address, a block's leading
// `#`, `-` or `>`), and what is left is found in the document's text,
// block by block, as ProseMirror positions.

/** A piece of Markdown as the words it draws: its inline marks and its blocks' leading marks taken off. */
export const plainOf = (markdown: string): string =>
  markdown
    .replaceAll(/!?\[(?<words>[^\]]*)\]\([^)]*\)/gu, "$<words>")
    .replaceAll(
      /^\s{0,3}(?:#{1,6}\s+|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+[.)]\s+|>\s?)/gmu,
      ""
    )
    .replaceAll(/(?<mark>\*\*|__|==|~~|`)(?<words>.+?)\k<mark>/gu, "$<words>")
    .replaceAll(/(?<![\w*])[*_](?<words>[^*_\n]+)[*_](?![\w*])/gu, "$<words>")
    .replaceAll(/\\(?<escaped>[\\`*_{}[\]()#+\-.!=~>|])/gu, "$<escaped>");

/** The document's text, a block per line, with the position each character stands at. */
const textOf = (doc: ProseMirrorNode) => {
  let text = "";
  const at: number[] = [];
  doc.descendants((node, pos) => {
    if (node.isTextblock) {
      if (text !== "") {
        text += "\n";
        at.push(-1);
      }
      let offset = 0;
      for (const child of node.children) {
        if (child.isText) {
          const words = child.text ?? "";
          for (let index = 0; index < words.length; index += 1) {
            at.push(pos + 1 + offset + index);
          }
          text += words;
        } else {
          // A hard break or an atom: a stop no quote spans.
          text += "\u0000";
          at.push(-1);
        }
        offset += child.nodeSize;
      }
      return false;
    }
    return true;
  });
  return { text, at };
};

/** A range of the document, as ProseMirror positions. */
export interface TextRange {
  from: number;
  to: number;
}

/**
 * The first place `words` stand in `text` (whose characters stand at
 * `at`) that crosses no stop and overlaps none of `taken`.
 */
const firstFree = (
  text: string,
  at: readonly number[],
  words: string,
  taken: readonly TextRange[]
): TextRange | undefined => {
  let free: TextRange | undefined;
  let index = text.indexOf(words);
  while (free === undefined && index !== -1) {
    const from = at[index];
    const last = at[index + words.length - 1];
    const found =
      from === undefined || last === undefined || from < 0 || last < 0
        ? undefined
        : { from, to: last + 1 };
    if (
      found !== undefined &&
      found.to - found.from === words.length &&
      !taken.some((one) => one.from < found.to && found.from < one.to)
    ) {
      free = found;
    }
    index = text.indexOf(words, index + 1);
  }
  return free;
};

/**
 * Where each of `quotes` stands in `doc`: the first place its words are
 * that no quote before it took, or undefined where they are nowhere (or
 * across a hard break).
 */
export const rangesOf = (
  doc: ProseMirrorNode,
  quotes: readonly string[]
): (TextRange | undefined)[] => {
  const { text, at } = textOf(doc);
  const taken: TextRange[] = [];
  return quotes.map((quote) => {
    const words = plainOf(quote);
    const found =
      words.trim() === "" ? undefined : firstFree(text, at, words, taken);
    if (found !== undefined) {
      taken.push(found);
    }
    return found;
  });
};
