// docx-preview starts a page only where a Word file says one starts, and
// leaves the rest to Word. Here what runs past a page's foot goes on to the
// next, block by block, a table row by row with its head again on top, and a
// heading never stays behind without what it is over.

/** A computed length, "96px", as its number. */
const pixels = (length: string): number => Number(length.replace("px", ""));

/** How far down its page `block` reaches, in the page's own pixels. */
const footOf = (block: HTMLElement): number =>
  block.offsetTop + block.offsetHeight;

/** Whether `block` is a heading: Word's own styles of one. */
const isHeading = (block: Element | undefined): boolean =>
  block !== undefined && /\bdocx_heading\d\b/iu.test(block.className);

/** The part of `table` from its first row past `limit`, its head on top again; none where not one row fits before. */
const restOf = (
  table: HTMLTableElement,
  limit: number
): HTMLTableElement | undefined => {
  const rows = [...table.rows];
  const from = rows.findIndex((row) => table.offsetTop + footOf(row) > limit);
  // The head alone is no part of a table.
  if (from < 2) {
    return undefined;
  }
  const rest = table.cloneNode(true);
  if (!(rest instanceof HTMLTableElement)) {
    return undefined;
  }
  // Said once already, to who hears the page and to find.
  rest.rows[0]?.setAttribute("aria-hidden", "true");
  for (const [at, row] of [...rest.rows].entries()) {
    if (at > 0 && at < from) {
      row.remove();
    }
  }
  for (const row of rows.slice(from)) {
    row.remove();
  }
  return rest;
};

/** What of `page`'s blocks goes on to the next page, taken off it; none where all fits. */
const overflowOf = (words: HTMLElement, limit: number): Element[] => {
  const blocks = [...words.children];
  const past = blocks.findIndex(
    (block) => block instanceof HTMLElement && footOf(block) > limit
  );
  const block = blocks[past];
  if (block === undefined) {
    return [];
  }
  const rest =
    block instanceof HTMLTableElement ? restOf(block, limit) : undefined;
  if (rest !== undefined) {
    return [rest, ...blocks.slice(past + 1)];
  }
  let from = past;
  while (from > 0 && isHeading(blocks[from - 1])) {
    from -= 1;
  }
  // What is taller than a page by itself stands on one of its own.
  return blocks.slice(from === 0 ? past + 1 : from);
};

/** Lays `page`, one of docx-preview's, out as as many pages as it takes. */
const splitPage = (page: HTMLElement): void => {
  let last = page;
  // A file can't be longer than its words: each turn leaves some behind.
  for (;;) {
    const words = last.querySelector<HTMLElement>(":scope > article");
    const { minHeight, paddingBottom } = getComputedStyle(last);
    const limit = pixels(minHeight) - pixels(paddingBottom);
    if (words === null || !(limit > 0)) {
      return;
    }
    const over = overflowOf(words, limit);
    if (over.length === 0) {
      return;
    }
    const next = last.cloneNode(true);
    if (!(next instanceof HTMLElement)) {
      return;
    }
    next.querySelector(":scope > article")?.replaceChildren(...over);
    last.after(next);
    last = next;
  }
};

/** Lays the pages docx-preview drew in `into` out as they would print, each with its number, which it leaves out, where the file's foot is for that alone. */
export const layPages = (into: HTMLElement): void => {
  for (const page of into.querySelectorAll<HTMLElement>("section.docx")) {
    splitPage(page);
  }
  for (const [at, page] of [
    ...into.querySelectorAll("section.docx"),
  ].entries()) {
    const foot = page.querySelector<HTMLElement>(":scope > footer p");
    if (foot?.textContent === "") {
      foot.textContent = String(at + 1);
      foot.style.color = "#767672";
      foot.style.fontSize = "9pt";
    }
  }
};
