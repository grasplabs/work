/** What scrolls `element`: its nearest ancestor that scrolls, or the window. */
export const scrollerOf = (element: HTMLElement): HTMLElement | null => {
  for (
    let parent = element.parentElement;
    parent !== null;
    parent = parent.parentElement
  ) {
    const { overflowY } = getComputedStyle(parent);
    if (overflowY === "auto" || overflowY === "scroll") {
      return parent;
    }
  }
  return null;
};
