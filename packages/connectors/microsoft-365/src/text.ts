import { htmlNamespace, readHtml } from "@grasp-os/sdk/connector/formats";
import type { HtmlElement, HtmlNode } from "@grasp-os/sdk/connector/formats";

/**
 * Elements whose content a browser never shows: what a page runs or is
 * styled with, its head and title, what stands in for scripts, frames,
 * objects, media and widgets, a list of suggestions, a list to pick from
 * (which shows one option of all it holds, as a widget). A template's content
 * is outside the tree already.
 */
const unread: ReadonlySet<string> = new Set([
  "script",
  "style",
  "head",
  "title",
  "noscript",
  "iframe",
  "noembed",
  "noframes",
  "audio",
  "video",
  "canvas",
  "object",
  "datalist",
  "select",
  "meter",
  "progress",
  "rp",
]);

const hasAttribute = ({ attrs }: HtmlElement, attribute: string): boolean =>
  attrs.some(({ name }) => name === attribute);

/**
 * Whether a browser hides `element` and all it holds. A drawing (SVG) or
 * a formula (MathML) is read as an image is, for none of its text: which
 * of its characters a browser draws turns on its structure, conditions
 * and styles, more than a reader can follow without passing hidden text
 * for shown. What the parser moves out of one is a page's again.
 */
const isUnread = (element: HtmlElement): boolean =>
  element.namespaceURI !== htmlNamespace ||
  unread.has(element.tagName) ||
  hasAttribute(element, "hidden") ||
  hasAttribute(element, "popover") ||
  (element.tagName === "dialog" && !hasAttribute(element, "open"));

/**
 * What a browser shows of what `element` holds: of a closed `details`,
 * only its first `summary`.
 */
const shownChildren = (element: HtmlElement): readonly HtmlNode[] => {
  if (element.tagName !== "details" || hasAttribute(element, "open")) {
    return element.childNodes;
  }
  const summary = element.childNodes.find(
    (node) => "tagName" in node && node.tagName === "summary"
  );
  return summary === undefined ? [] : [summary];
};

/** Elements on lines of their own: paragraphs, headings, list items, table rows, sections. */
const lineEnds: ReadonlySet<string> = new Set([
  "p",
  "div",
  "section",
  "article",
  "header",
  "footer",
  "main",
  "nav",
  "aside",
  "address",
  "figure",
  "figcaption",
  "dl",
  "dt",
  "dd",
  "hr",
  "caption",
  "form",
  "fieldset",
  "center",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "li",
  "tr",
  "table",
  "ul",
  "ol",
  "pre",
  "blockquote",
  "details",
  "summary",
]);

/** HTML's whitespace, which a browser shows as one space outside `pre`. */
const whitespace = /[\t\n\f\r ]+/gu;
const noBreakSpace = /\u00A0/gu;
const spacesBeforeBreak = /[ \t]+\n/gu;
const spacesBeforeTab = / +\t/gu;
const blankLines = /\n{2,}/gu;

/** What ends once an element's content is read: a line, a cell, `pre`. */
interface Leaving {
  leave: "line" | "cell" | "inCell" | "pre";
}

/**
 * The text of HTML as Graph gives it (a OneNote page, a Teams message),
 * parsed as a browser parses it (`readHtml`), so no markup passes for
 * text and no text hides in markup: a line per paragraph, heading, list
 * item and table row, cells apart by a tab, whitespace as a browser shows
 * it (a no-break space as a space), and no blank lines. What a browser
 * never shows is no text of it, nor are images, drawings, ink and
 * attachments. Read in a loop, not by recursion, so markup however deep
 * or wide can't exhaust the stack; markup that nests too deep, or would
 * build more than its length, is refused (`readHtml`).
 */
export const htmlText = (html: string): string => {
  const pieces: string[] = [];
  const steps: (HtmlNode | Leaving)[] = [];
  const pushChildren = (nodes: readonly HtmlNode[]): void => {
    for (let at = nodes.length - 1; at >= 0; at -= 1) {
      const node = nodes[at];
      if (node !== undefined) {
        steps.push(node);
      }
    }
  };
  pushChildren(readHtml(html).childNodes);
  let pre = 0;
  let cells = 0;
  let rowCells = 0;
  /** Whether nothing but a line break or a tab stands before what comes next. */
  let atBreak = true;
  /** Whether a space does. */
  let spaced = false;
  const push = (text: string): void => {
    if (text !== "") {
      pieces.push(text);
      atBreak = text.endsWith("\n") || text.endsWith("\t");
      spaced = text.endsWith(" ");
    }
  };
  /** A space between words, one however many ask for it, as a browser shows it. */
  const space = (): void => {
    if (!atBreak && !spaced) {
      push(" ");
    }
  };
  const leave = ({ leave: what }: Leaving): void => {
    if (what === "line") {
      push("\n");
    } else if (what === "inCell") {
      space();
    } else if (what === "cell") {
      cells -= 1;
    } else {
      pre -= 1;
    }
  };
  const read = (text: string): void => {
    if (pre > 0) {
      push(text);
      return;
    }
    const collapsed = text
      .replaceAll(noBreakSpace, " ")
      .replaceAll(whitespace, " ");
    push(atBreak || spaced ? collapsed.trimStart() : collapsed);
  };
  const enter = (element: HtmlElement): void => {
    const { tagName } = element;
    if (tagName === "br" && cells > 0) {
      space();
    } else if (tagName === "br") {
      push("\n");
    } else if (tagName === "tr") {
      rowCells = 0;
    }
    if (tagName === "td" || tagName === "th") {
      // A row's cells apart by a tab, however their ends are written.
      if (rowCells > 0) {
        push("\t");
      }
      rowCells += 1;
      cells += 1;
      steps.push({ leave: "cell" });
    } else if (lineEnds.has(tagName)) {
      // A block starts a line of its own, as a browser shows it; in a
      // cell, it keeps to the cell's line.
      const inCell = cells > 0 && tagName !== "tr" && tagName !== "table";
      if (inCell) {
        space();
      } else if (!atBreak) {
        push("\n");
      }
      steps.push({ leave: inCell ? "inCell" : "line" });
    }
    if (tagName === "pre") {
      pre += 1;
      steps.push({ leave: "pre" });
    }
    pushChildren(shownChildren(element));
  };
  for (let step = steps.pop(); step !== undefined; step = steps.pop()) {
    if ("leave" in step) {
      leave(step);
    } else if (step.nodeName === "#text" && "value" in step) {
      read(step.value);
    } else if ("tagName" in step && !isUnread(step)) {
      enter(step);
    }
  }
  return pieces
    .join("")
    .replaceAll(spacesBeforeBreak, "\n")
    .replaceAll(spacesBeforeTab, "\t")
    .replaceAll(blankLines, "\n")
    .trim();
};

/** Text as HTML takes it: no markup of its own. */
export const escapeHtml = (text: string): string =>
  text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");

/** Text's lines, each as HTML takes it. */
export const htmlLines = (text: string): string[] =>
  text.split(/\r\n|\r|\n/u).map(escapeHtml);
