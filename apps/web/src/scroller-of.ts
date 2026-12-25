/** What scrolls `element`: its nearest ancestor that scrolls, or the window. */
export const scrollerOf = (element: HTMLElement): HTMLElement | null => {
  for (
    let parent = element.parentElement;
    parent !== null &&
    parent !== document.body &&
    parent !== document.documentElement;
    parent = parent.parentElement
  ) {
    const { overflow, overflowY } = getComputedStyle(parent);
    const y = overflowY || overflow;
    if (y === "auto" || y === "scroll") {
      return parent;
    }
  }
  return null;
};
