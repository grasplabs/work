import type { MarkdownNode } from "../markdown-words.ts";

// The words of a line of Markdown as a Word or PowerPoint file takes them:
// one after another, each with how it stands. Nothing in them loads or
// runs: a picture is its words, HTML is text, and a link leads only to a
// web page or a mail.

/** Words in one look. */
export interface Run {
  text: string;
  bold?: boolean;
  italic?: boolean;
  strike?: boolean;
  code?: boolean;
  /** Where it leads: a page's or a mail's address. */
  link?: string;
}

/** The addresses a document's reference links lead to, by name. */
export type Definitions = ReadonlyMap<string, string>;

export const definitionsOf = (blocks: readonly MarkdownNode[]): Definitions => {
  const definitions = new Map<string, string>();
  for (const block of blocks) {
    if (block.type === "definition" && !definitions.has(block.identifier)) {
      definitions.set(block.identifier, block.url);
    }
  }
  return definitions;
};

/** Longest address Word and PowerPoint open. */
const longestAddress = 2000;

/** `address` where a file may link to it: a web page or a mail, nothing else a click could start. */
const safeAddress = (address: string | undefined): string | undefined => {
  if (address === undefined || !URL.canParse(address)) {
    return undefined;
  }
  const { protocol, href } = new URL(address);
  return ["http:", "https:", "mailto:"].includes(protocol) &&
    href.length <= longestAddress
    ? href
    : undefined;
};

/** Characters a file's XML can't hold. */
const notInXml =
  // oxlint-disable-next-line no-control-regex -- these are what is taken out
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]|\p{Surrogate}/gu;

/** `text` with only what a file's XML can hold. */
export const clean = (text: string): string => text.replaceAll(notInXml, "");

/** What a mark round words makes of them. */
const looks: Readonly<Record<string, Omit<Run, "text">>> = {
  strong: { bold: true },
  emphasis: { italic: true },
  delete: { strike: true },
};

const lineBreak = /^<br\s*\/?>$/iu;

/** The runs of `node`; a line break is a run that is "\n" alone. */
export const runsOf = (
  node: MarkdownNode,
  definitions: Definitions,
  look: Omit<Run, "text"> = {}
): Run[] => {
  const inside = (more: Omit<Run, "text"> = {}): Run[] =>
    "children" in node
      ? node.children.flatMap((child) =>
          runsOf(child, definitions, { ...look, ...more })
        )
      : [];
  const led = (address: string | undefined): Omit<Run, "text"> => {
    const link = look.link ?? safeAddress(address);
    return link === undefined ? {} : { link };
  };
  if (node.type === "text" || node.type === "inlineMath") {
    return [{ ...look, text: clean(node.value).replaceAll(/\s+/gu, " ") }];
  }
  if (node.type === "inlineCode") {
    return [{ ...look, text: clean(node.value), code: true }];
  }
  if (node.type === "html") {
    return lineBreak.test(node.value)
      ? [{ text: "\n" }]
      : [{ ...look, text: clean(node.value) }];
  }
  if (node.type === "break") {
    return [{ text: "\n" }];
  }
  if (node.type === "link") {
    return inside(led(node.url));
  }
  if (node.type === "linkReference") {
    return inside(led(definitions.get(node.identifier)));
  }
  if (node.type === "image") {
    const link = led(node.url);
    const text = clean(node.alt ?? "") || (link.link ?? "");
    return text === "" ? [] : [{ ...look, ...link, text }];
  }
  if (node.type === "imageReference") {
    return [{ ...look, text: clean(node.alt ?? "") }];
  }
  if (node.type === "footnoteReference") {
    return [{ ...look, text: `[${clean(node.label ?? node.identifier)}]` }];
  }
  return inside(looks[node.type]);
};
