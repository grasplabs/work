/** What ends a press, or shows that its end was missed: another window took over. */
const endings = [
  "pointerup",
  // A tap's own come after its pointerup, just before its click.
  "mouseup",
  "pointercancel",
  "keyup",
  "blur",
] as const;

/**
 * Settles once what is pressed is let go of, its click come; at once where
 * nothing is. A press on something else leaves a field first: what is said
 * of that field then would move what is pressed from under the pointer, and
 * its click would miss.
 */
export const pressOver = async (): Promise<void> => {
  if (document.querySelector(":active") === null) {
    return;
  }
  const over = Promise.withResolvers<boolean>();
  const listens = new AbortController();
  for (const ending of endings) {
    window.addEventListener(
      ending,
      () => {
        listens.abort();
        // The click comes in this same turn.
        setTimeout(() => {
          over.resolve(true);
        }, 0);
      },
      { signal: listens.signal }
    );
  }
  await over.promise;
};
