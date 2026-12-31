/** How long a browser without idle callbacks (Safari) waits instead. */
const idleFallbackMs = 3000;

/** Runs `run` once the browser is idle; what it returns stops the wait. */
export const whenIdle = (run: () => void): (() => void) => {
  if (typeof window.requestIdleCallback === "function") {
    const idle = window.requestIdleCallback(run);
    return () => {
      window.cancelIdleCallback(idle);
    };
  }
  const timer = setTimeout(run, idleFallbackMs);
  return () => {
    clearTimeout(timer);
  };
};
