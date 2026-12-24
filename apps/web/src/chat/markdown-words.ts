import type { MarkdownRoot } from "@grasp-os/ui/components/markdown";

// What Markdown says, without its marks: for an excerpt, a card's preview
// and what a link is called.

/** A node of a Markdown text, as the Markdown component parses it. */
export type MarkdownNode = MarkdownRoot | MarkdownRoot["children"][number];

/** The nodes that hold blocks, which stand a space apart; the parts of any other run on as one text. */
const blockNodes = new Set<string>([
  "root",
  "blockquote",
  "list",
  "listItem",
  "table",
  "tableRow",
]);

/** What says nothing where it stands: a rule, and what a link or a note points to. */
const wordless = new Set<string>([
  "thematicBreak",
  "definition",
  "footnoteDefinition",
]);

const lineBreak = /^<br\s*\/?>$/iu;

const read = (node: MarkdownNode, literalHtml: boolean): string => {
  if (wordless.has(node.type)) {
    return "";
  }
  if (node.type === "break") {
    return " ";
  }
  if (node.type === "html" && !literalHtml) {
    return lineBreak.test(node.value) ? " " : "";
  }
  if ("children" in node) {
    const parts = node.children.map((child) => read(child, literalHtml));
    return blockNodes.has(node.type)
      ? parts.filter((part) => part.trim() !== "").join(" ")
      : parts.join("");
  }
  if ("alt" in node) {
    return node.alt ?? "";
  }
  return "value" in node ? node.value : "";
};

/**
 * The plain words of `node` on one line, a picture's as it is described. A
 * tag is dropped, as an answer draws it; `literalHtml` keeps it as text, for
 * words that came from elsewhere, where a tag may be what they are about.
 */
export const plainWordsOf = (
  node: MarkdownNode,
  { literalHtml = false } = {}
): string => read(node, literalHtml).replaceAll(/\s+/gu, " ").trim();
