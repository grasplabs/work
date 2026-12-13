// Waiting in a DOM test for what the page shows, by the event itself: a
// test never counts ticks or waits out a time for a page to get there, as
// how long that takes (a page's code coming, a timer of the router's)
// differs from one machine to the next.

/**
 * The first element matching `selector`, once the document has one: at
 * once if it has, or as the change that adds it is made.
 */
export const untilShown = async (selector: string): Promise<Element> => {
  const now = document.querySelector(selector);
  if (now !== null) {
    return now;
  }
  const { promise, resolve } = Promise.withResolvers<Element>();
  const watch = new MutationObserver(() => {
    const found = document.querySelector(selector);
    if (found !== null) {
      watch.disconnect();
      resolve(found);
    }
  });
  watch.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
  });
  return await promise;
};

/**
 * Once the document has no element matching `selector`: at once if it
 * has none, or as the change that takes the last away is made.
 */
export const untilGone = async (selector: string): Promise<void> => {
  if (document.querySelector(selector) === null) {
    return;
  }
  const { promise, resolve } = Promise.withResolvers<boolean>();
  const watch = new MutationObserver(() => {
    if (document.querySelector(selector) === null) {
      watch.disconnect();
      resolve(true);
    }
  });
  watch.observe(document.body, {
    subtree: true,
    childList: true,
    attributes: true,
  });
  await promise;
};
