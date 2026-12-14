// The first runs' rendered pictures (first-run-pictures/) are imported, so
// Vite names them by their content's hash under /assets/, as it names the
// build's other files: core lets a browser keep those for a year
// (apps/core/src/frontend.ts), so a second visit asks for none of them. A
// file in public/ keeps its own name, which core can't let a browser keep:
// each visit asked again for every piece before drawing it.

/** How long a first run waits on its pictures before it shows what it has. */
const decodeDeadlineMs = 5000;

/**
 * Tells `done` whether every one of `images` decoded within the deadline:
 * false once one fails or the deadline passes, whichever comes first, and
 * nothing once `signal` aborts.
 */
export const whenDecoded = (
  images: readonly HTMLImageElement[],
  signal: AbortSignal,
  done: (decoded: boolean) => void
): void => {
  let settled = false;
  const settle = (decoded: boolean) => {
    if (settled || signal.aborted) {
      return;
    }
    settled = true;
    done(decoded);
  };
  const deadline = window.setTimeout(() => {
    settle(false);
  }, decodeDeadlineMs);
  signal.addEventListener(
    "abort",
    () => {
      window.clearTimeout(deadline);
    },
    { once: true }
  );
  const decodeAll = async () => {
    try {
      await Promise.all(
        images.map(async (image) => {
          await image.decode();
        })
      );
      settle(true);
    } catch {
      settle(false);
    } finally {
      window.clearTimeout(deadline);
    }
  };
  void decodeAll();
};
