// Find in a file shown over the whole window (artifact-workspace.tsx):
// where a query stands in the words drawn, marked with the browser's
// highlights.

/** What a regular expression would read as its own syntax, written as plain characters. */
const special = /[.*+?^${}()|[\]\\]/gu;

/** What stands among the words but isn't the file's: its styles, the viewer's controls, a page's number, a table's head said again. */
const aside = 'style, script, footer, [role="toolbar"], [aria-hidden="true"]';

/** What ends a run of words: no match goes from one into the next. */
const block =
  "p, li, td, th, caption, h1, h2, h3, h4, h5, h6, pre, blockquote, dt, dd, div, section, article";

/** Whether `node` is in what isn't the file's words. */
export const isAside = (node: Node): boolean =>
  (node instanceof Element ? node : node.parentElement)?.closest(aside) !==
  null;

interface Run {
  node: Text;
  start: number;
}

/** The words in `root` as one text, a line for each block, and where each text node's start. */
const wordsIn = (root: HTMLElement): { text: string; runs: Run[] } => {
  const walker = document.createTreeWalker(
    root,
    // oxlint-disable-next-line no-bitwise -- how the DOM asks for both
    NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT,
    (node) =>
      node instanceof Element && node.matches(aside)
        ? NodeFilter.FILTER_REJECT
        : NodeFilter.FILTER_ACCEPT
  );
  const runs: Run[] = [];
  const parts: string[] = [];
  let length = 0;
  let inBlock: Element | null = null;
  const add = (part: string) => {
    parts.push(part);
    length += part.length;
  };
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node instanceof HTMLBRElement) {
      add("\n");
    }
    if (node instanceof Text) {
      const its = node.parentElement?.closest(block) ?? null;
      if (its !== inBlock) {
        add("\n");
        inBlock = its;
      }
      runs.push({ node, start: length });
      add(node.data);
    }
  }
  return { text: parts.join(""), runs };
};

/**
 * Every place `query` stands in `root`'s words, case aside, across the
 * runs of text it is drawn in (a word half in bold) but never from one
 * paragraph or cell into the next: matched in the words as they are, so
 * each range stands where its letters do, in any language.
 */
export const matchesIn = (root: HTMLElement, query: string): Range[] => {
  const needle = query.trim();
  if (needle === "") {
    return [];
  }
  const { text, runs } = wordsIn(root);
  const ranges: Range[] = [];
  const pattern = new RegExp(needle.replaceAll(special, "\\$&"), "giu");
  // The matches come in order, so the runs are gone through once.
  let at = 0;
  for (const match of text.matchAll(pattern)) {
    const end = match.index + match[0].length;
    while ((runs[at + 1]?.start ?? Infinity) <= match.index) {
      at += 1;
    }
    const from = runs[at];
    // The last run that starts before its end, so a match never ends at
    // the start of the run after its last letter.
    while ((runs[at + 1]?.start ?? Infinity) < end) {
      at += 1;
    }
    const to = runs[at];
    if (from !== undefined && to !== undefined) {
      const range = document.createRange();
      range.setStart(from.node, match.index - from.start);
      range.setEnd(to.node, end - to.start);
      ranges.push(range);
    }
  }
  return ranges;
};

/** The browser's highlights, where it has them (not every test's document does). */
export const highlights = (): HighlightRegistry | undefined =>
  typeof CSS !== "undefined" && "highlights" in CSS
    ? CSS.highlights
    : undefined;
