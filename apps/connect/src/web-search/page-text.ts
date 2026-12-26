import {
  markdownLimits,
  withinMarkdownLimits,
} from "@grasp-os/shared/markdown-limits";
import type { Nodes } from "mdast";
import { fromMarkdown } from "mdast-util-from-markdown";

/** An address as it stands in a text, up to what closes a link or a tag around it. */
const address =
  /<(?:https?:\/\/|www\.)[^\s<>]+>|(?:https?:\/\/|www\.)[^\s<>()[\]"]+/giu;
/** Stands where an address was, so a link still reads as one: a sign no text uses. */
const gone = "\uE000";

/** A part of a page's source that is none of its words, and what stands there instead. */
type Cut = [from: number, to: number, by: string];

/** What `node` holds of `source` besides its words, in order: its pictures, its tags and where its links go. */
const cutsIn = (node: Nodes, source: string): Cut[] => {
  const from = node.position?.start.offset ?? 0;
  const to = node.position?.end.offset ?? 0;
  if (node.type === "html") {
    // A blank for each tag, as the cells of a table have nothing else between them.
    return [...source.slice(from, to).matchAll(/<[^<>]*>/gu)].map(
      ({ 0: tag, index }): Cut => [from + index, from + index + tag.length, " "]
    );
  }
  if (
    node.type === "image" ||
    node.type === "imageReference" ||
    node.type === "definition"
  ) {
    return [[from, to, ""]];
  }
  if (!("children" in node)) {
    return [];
  }
  const inside = node.children.flatMap((child) => cutsIn(child, source));
  if (node.type !== "link" && node.type !== "linkReference") {
    return inside;
  }
  const first = node.children.at(0)?.position?.start.offset ?? to;
  const last = node.children.at(-1)?.position?.end.offset ?? to;
  return [[from, first, ""], ...inside, [last, to, ""]];
};

const wordsIn = (node: Nodes): string => {
  if ("children" in node) {
    return node.children.map(wordsIn).join("");
  }
  return node.type === "text" || node.type === "inlineCode" ? node.value : "";
};

/**
 * The words of a page out of its Markdown, and its name: its first heading,
 * or `host` where it has none. Its pictures and the addresses in it stay
 * behind. They are long, an answer cites the page itself, and the model
 * opens no page because this one names it. It is no guard against the page's
 * author, who can spell an address in words. Of a page longer than a parser
 * reads in time only the start is read, and `length` is about all of it.
 */
export const pageTextOf = (
  markdown: string,
  host: string
): { title: string; text: string; length: number } => {
  const page = markdown.replaceAll(address, gone).trim();
  const source = [1, 2, 4]
    .map((part) => page.slice(0, markdownLimits.characters / part))
    .find(withinMarkdownLimits);
  if (source === undefined) {
    const text = page.replaceAll(gone, "").trim();
    return { title: host, text, length: text.length };
  }
  const tree = fromMarkdown(source);
  let words = "";
  let at = 0;
  for (const [from, to, by] of cutsIn(tree, source)) {
    words += `${source.slice(at, from)}${by}`;
    at = to;
  }
  const text = `${words}${source.slice(at)}`.replaceAll(gone, "").trim();
  const names = tree.children.map((node) =>
    node.type === "heading" && node.depth <= 2
      ? wordsIn(node).replaceAll(gone, "").trim()
      : ""
  );
  return {
    title: names.find((name) => name !== "") ?? host,
    text,
    length: text.length + page.length - source.length,
  };
};
