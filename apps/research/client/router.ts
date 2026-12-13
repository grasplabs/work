import { useSyncExternalStore } from "react";
import type { MouseEvent } from "react";

// Moving between the portal's pages without loading it again: the address
// changes through the History API, and a page that opens after such a move
// puts focus on its title, so a screen reader starts reading there.

const moved = "research:moved";
let navigated = false;

const subscribe = (notify: () => void) => {
  window.addEventListener("popstate", notify);
  window.addEventListener(moved, notify);
  return () => {
    window.removeEventListener("popstate", notify);
    window.removeEventListener(moved, notify);
  };
};

/** The path and query now: what the page shows. */
export const useAddress = (): string =>
  useSyncExternalStore(subscribe, () => location.pathname + location.search);

/** Whether the page on screen was reached by a move inside the portal. */
export const reachedByMove = (): boolean => navigated;

export const go = (path: string): void => {
  navigated = true;
  history.pushState(null, "", path);
  window.dispatchEvent(new Event(moved));
  window.scrollTo({ top: 0 });
};

/** A link's own click, kept inside the portal unless the person asked for a new tab or window. */
export const follow = (event: MouseEvent<HTMLAnchorElement>): void => {
  if (
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }
  event.preventDefault();
  const { pathname, search } = event.currentTarget;
  go(pathname + search);
};
