import type { MarkdownRoot } from "@grasp-os/ui/components/markdown";

import type { MarkdownNode } from "../markdown-words.ts";

// Where an answer's links stand in its Markdown. An answer being written is
// read again with every few words: only its last part is parsed again, as
// parsing all of it each time costs its length squared.

export type LinkNode = Extract<
  MarkdownNode,
  { type: "link" | "linkReference" }
>;
export type DefinitionNode = Extract<MarkdownNode, { type: "definition" }>;

/** The start of an answer that no more words change. */
interface Finished {
  /** The whole lines it was read in: only an answer that goes on from them has this start. */
  lines: string;
  /** Where it ends. */
  end: number;
  links: readonly LinkNode[];
}

/** A definition or a note, which any part can name, or a mark that shifts lines or places. */
const readWhole = /\]:|[\r\uFEFF]/u;

/** Before a line that starts a paragraph of its own, as `bounded` counts them. */
const paragraphs = /\n(?=[ \t>]*(?:[-*+|#\d\n]|$))/u;

const marksIn = (text: string): number =>
  text.replaceAll(/[^*_~[\]]/gu, "").length;

/**
 * Whether `body` holds the same links read a part at a time. Not past what
 * Damsko's parser reads with every mark (`bounded` in its parse.ts) either:
 * past it in one place, it reads the whole text with fewer.
 */
const readsInParts = (body: string): boolean =>
  !readWhole.test(body) &&
  marksIn(body) <= 5000 &&
  body.split(paragraphs).every((each) => marksIn(each) <= 1000) &&
  body.split(/[\t\n ]/u).every((word) => word.length <= 1000);

/** A blank line, right before the end. */
const afterBlank = /\n[ \t]*\n$/u;

/** The start of a line of indented code. */
const indented = /^(?: {4}| {0,3}\t)/u;

/** Where the line that `at` is on starts. */
const lineOf = (body: string, at: number): number =>
  at === 0 ? 0 : body.lastIndexOf("\n", at - 1) + 1;

/**
 * Where the last part of `body` that more words can still change starts: its
 * last block after a blank line, or a list's last item. None that starts on
 * the last line (from `last`), which may yet go on with the part before ("#",
 * then "#1"), and none from the first indented code on: after it the parser
 * takes a list that starts at 2 for a paragraph, which read alone is a list.
 */
const openPartOf = (
  body: string,
  last: number,
  blocks: readonly MarkdownNode[]
): number => {
  const startOf = (node: MarkdownNode) =>
    lineOf(body, node.position?.start.offset ?? 0);
  const code = blocks.findIndex(
    (block) =>
      block.type === "code" && indented.test(body.slice(startOf(block)))
  );
  const before = code === -1 ? blocks : blocks.slice(0, code);
  for (const block of before.toReversed()) {
    // Not its first, unless after a blank line: a list right under a
    // paragraph is read otherwise than alone, for the same reason.
    const items = block.type === "list" ? block.children.slice(1) : [];
    const item = items.map(startOf).findLast((start) => start < last);
    if (item !== undefined) {
      return item;
    }
    const start = startOf(block);
    if (start < last && afterBlank.test(body.slice(0, start))) {
      return start;
    }
  }
  return 0;
};

/** How many finished starts are kept: a few answers at once, each read as it came and with its addresses in. */
const mostKept = 8;

/**
 * Reads an answer's links and definitions, as Markdown reads them: not its
 * code or pictures. It keeps the finished starts it read last and goes on from
 * them.
 */
export const linkReader = (parse: (source: string) => MarkdownRoot) => {
  let finished: readonly Finished[] = [];
  return (body: string) => {
    const inParts = readsInParts(body);
    const before = inParts
      ? finished.find(({ lines }) => body.startsWith(lines))
      : undefined;
    const from = before?.end ?? 0;
    const addresses = new Map<string, string>();
    const definitions: DefinitionNode[] = [];
    const links: LinkNode[] = [...(before?.links ?? [])];
    const visit = (node: MarkdownNode) => {
      // Its place in `body`, not in the part of it that is read.
      for (const point of [node.position?.start, node.position?.end]) {
        if (point?.offset !== undefined) {
          point.offset += from;
        }
      }
      if (node.type === "definition") {
        definitions.push(node);
        if (!addresses.has(node.identifier)) {
          addresses.set(node.identifier, node.url);
        }
      } else if (node.type === "link" || node.type === "linkReference") {
        links.push(node);
      }
      if ("children" in node) {
        for (const child of node.children) {
          visit(child);
        }
      }
    };
    const root = parse(body.slice(from));
    visit(root);
    // A line nested too deep is read shorter than it is: its places are off.
    if (inParts && root.position?.end.offset === body.length) {
      const last = lineOf(body, body.length);
      const end = openPartOf(body, last, root.children);
      if (end > from) {
        const next = {
          lines: body.slice(0, last),
          end,
          // A bare address the parser gives no place is in no answer's citations.
          links: links.filter(
            ({ position }) => (position?.start.offset ?? end) < end
          ),
        };
        const others = finished.filter((each) => each !== before);
        finished = [next, ...others].slice(0, mostKept);
      }
    }
    return {
      definitions,
      links: links.map((node) => ({
        node,
        url: node.type === "link" ? node.url : addresses.get(node.identifier),
      })),
    };
  };
};
