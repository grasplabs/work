import { act } from "react";

import { wordsOf } from "./test-words.ts";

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

/**
 * Lets everything already on its way arrive and be drawn: every reply a
 * stand-in gave, and what the page then asks, up to its next timer. For
 * something that takes longer, wait for what it shows (`untilShown`), or
 * move a faked clock past it.
 */
export const settled = async (): Promise<void> => {
  await act(async () => {
    const { promise, resolve } = Promise.withResolvers<boolean>();
    setTimeout(resolve, 0, true);
    await promise;
  });
};

/**
 * Presses `what`, or the button in `within` with that name (its label, or
 * else its words): the last of them, as an open dialog comes after the
 * page. Fails without one, so a button renamed since can't pass for a press
 * that did nothing.
 */
export const press = async (
  what: string | Element | null | undefined,
  within: ParentNode = document
): Promise<void> => {
  const pressed =
    typeof what === "string"
      ? [...within.querySelectorAll("button")].findLast(
          (each) => (each.getAttribute("aria-label") ?? wordsOf(each)) === what
        )
      : what;
  if (!(pressed instanceof HTMLElement)) {
    throw new TypeError(
      typeof what === "string" ? `No button ${what}` : "Nothing to press"
    );
  }
  await act(async () => {
    pressed.click();
    await Promise.resolve();
  });
  await settled();
};

/** Types `text` into `field` in place of what it holds, as React hears a person type. */
export const typeInto = async (
  field: Element | null | undefined,
  text: string
): Promise<void> => {
  if (!(
    field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement
  )) {
    throw new TypeError("No field to type in");
  }
  await act(async () => {
    Reflect.getOwnPropertyDescriptor(
      Object.getPrototypeOf(field),
      "value"
    )?.set?.call(field, text);
    field.dispatchEvent(new Event("input", { bubbles: true }));
    await Promise.resolve();
  });
};
