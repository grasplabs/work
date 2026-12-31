// The timing the docked panels (panels.tsx) and the floating window
// (float-window.tsx) share: each draws the state it starts from, then
// moves for as long as its own CSS transition says.

/** How long an element's own transition takes, in milliseconds: 0 with reduced motion, or without it. */
const moveTime = (element: Element | null | undefined): number => {
  if (element === null || element === undefined) {
    return 0;
  }
  const time = (
    getComputedStyle(element).transitionDuration.split(",")[0] ?? ""
  ).trim();
  const value = Number(time.replace(/m?s$/u, ""));
  if (Number.isNaN(value)) {
    return 0;
  }
  return time.endsWith("ms") ? value : value * 1000;
};

/** Runs `done` once the start state has been drawn: two frames on. Returns the clean-up. */
export const afterPaint = (done: () => void) => {
  let second = 0;
  const first = requestAnimationFrame(() => {
    second = requestAnimationFrame(done);
  });
  return () => {
    cancelAnimationFrame(first);
    cancelAnimationFrame(second);
  };
};

/** Runs `done` when `element`'s movement has ended. Returns the clean-up. */
export const afterMove = (
  element: Element | null | undefined,
  done: () => void
) => {
  const timer = setTimeout(done, moveTime(element) + 20);
  return () => {
    clearTimeout(timer);
  };
};
