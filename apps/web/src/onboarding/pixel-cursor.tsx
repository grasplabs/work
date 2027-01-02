// A wait that ends with whatever asked for it, and whether to move at all:
// what Stephen's guide in the interview and the setup's drawings share.

const stillQuery = "(prefers-reduced-motion: reduce)";

/** Whether the person asked for less motion, right now. */
export const isStill = (): boolean =>
  typeof matchMedia !== "function" || matchMedia(stillQuery).matches;

export const wait = async (ms: number, signal: AbortSignal): Promise<void> => {
  // oxlint-disable-next-line promise/avoid-new -- setTimeout has no promise form in browsers
  await new Promise<void>((resolve, reject) => {
    let id = 0;
    const stop = () => {
      clearTimeout(id);
      reject(new Error("Gone"));
    };
    id = window.setTimeout(() => {
      signal.removeEventListener("abort", stop);
      resolve();
    }, ms);
    if (signal.aborted) {
      stop();
      return;
    }
    signal.addEventListener("abort", stop, { once: true });
  });
};
