/** How long a part is followed as it opens: past its opening, which is over within it. */
const OPENING_MS = 300;

/** A computed length ("32px") in pixels; none for "auto". */
const pixels = (length: string): number =>
  Number(length.replace(/px$/u, "")) || 0;

/**
 * Keeps all of `part` in view in its panel as it opens, its start first
 * where it has more than the panel shows, clear of the body's faded foot.
 * Only the panel's own body scrolls, never the canvas or the page, only as
 * far as it takes and only as the part, the body or what the body holds
 * changes its size: so it follows a row that grows open, and a part inside
 * one that opens round it. What it returns stops following at once: as the
 * part goes, or closes again first.
 */
export const followOpening = (part: HTMLElement): (() => void) | undefined => {
  const scroller = part.closest('[data-slot="panel-body"]');
  if (scroller === null) {
    return undefined;
  }
  // Clear of what the body keeps clear at its edges: the fade at its foot.
  const room = getComputedStyle(scroller);
  const start = pixels(room.scrollPaddingBlockStart);
  const end = pixels(room.scrollPaddingBlockEnd);
  const sizes = new ResizeObserver(() => {
    const { top, bottom } = part.getBoundingClientRect();
    const box = scroller.getBoundingClientRect();
    const by = Math.min(bottom - (box.bottom - end), top - (box.top + start));
    if (by > 0) {
      scroller.scrollTop += by;
    }
  });
  sizes.observe(part);
  sizes.observe(scroller);
  if (scroller.firstElementChild !== null) {
    sizes.observe(scroller.firstElementChild);
  }
  const timer = setTimeout(() => {
    sizes.disconnect();
  }, OPENING_MS);
  return () => {
    clearTimeout(timer);
    sizes.disconnect();
  };
};
