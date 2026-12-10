// Find and zoom in a file viewer (the Artifact workspace, the Inbox's
// report): where a query stands in the words drawn, marked with the
// browser's highlights, and the zoom's steps, as #2503's viewer has them.

/** The zoom's steps, in percent. */
export const ZOOMS = [50, 67, 80, 90, 100, 110, 125, 150, 175, 200, 250, 300];

/** A zoom: a step in percent, or the page fitted to the canvas. */
export type Zoom = number | "fit";

/** The next step of the zoom in `direction` from `from`, "fit" counting as 100%. */
export const zoomStep = (from: Zoom, direction: 1 | -1): number => {
  const now = from === "fit" ? 100 : from;
  if (direction > 0) {
    return ZOOMS.find((step) => step > now) ?? ZOOMS.at(-1) ?? now;
  }
  return ZOOMS.findLast((step) => step < now) ?? ZOOMS[0] ?? now;
};

/** What a regular expression would read as its own syntax, written as plain characters. */
const special = /[.*+?^${}()|[\]\\]/gu;

/** Where `offset` of the joined text falls: its text node and its place in it. */
const placeOf = (
  nodes: readonly { node: Text; start: number }[],
  offset: number,
  end: boolean
): { node: Text; at: number } | undefined => {
  // The last node that starts at or before it (for an end, before it), so a
  // match never ends at the start of the node after its last letter.
  const found = nodes.findLast(({ start }) =>
    end ? start < offset : start <= offset
  );
  return found === undefined
    ? undefined
    : { node: found.node, at: offset - found.start };
};

/**
 * Every place `query` stands in `root`'s words, case aside, across the
 * runs of text it is drawn in (code split into coloured parts): matched in
 * the words as they are, so each range stands where its letters do, in any
 * language.
 */
export const matchesIn = (root: HTMLElement, query: string): Range[] => {
  const needle = query.trim();
  if (needle === "") {
    return [];
  }
  const nodes: { node: Text; start: number }[] = [];
  let text = "";
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
    if (node instanceof Text) {
      nodes.push({ node, start: text.length });
      text += node.data;
    }
  }
  const ranges: Range[] = [];
  const pattern = new RegExp(needle.replaceAll(special, "\\$&"), "giu");
  for (const match of text.matchAll(pattern)) {
    const from = placeOf(nodes, match.index, false);
    const to = placeOf(nodes, match.index + match[0].length, true);
    if (from !== undefined && to !== undefined) {
      const range = document.createRange();
      range.setStart(from.node, from.at);
      range.setEnd(to.node, to.at);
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
