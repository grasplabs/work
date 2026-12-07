// Narrow window: under the lg breakpoint (1024px) the page is too narrow to stand beside a sidebar
// or an end panel, so each is a sheet over it. A sheet belongs to that layout alone and keeps its
// own open state, apart from the one beside the page: as the window widens past the narrow width an
// open sheet closes through its own setter, so a page that keeps the state hears it, and it never
// opens again by itself when the window narrows. Turned within the narrow width, it stays as it is.
//
//   const narrow = useNarrowWindow();
//   useClosesWhenWide(() => sheetOpen, () => setSheetOpen(false));
"use client";

import { useEffect, useEffectEvent, useSyncExternalStore } from "react";

import { px } from "../lib/tokens.values";

/** The narrow window, as a media query. */
const NARROW = `(width < ${px.lg}px)`;

const watch = (change: () => void) => {
  const query = window.matchMedia(NARROW);
  query.addEventListener("change", change);
  return () => {
    query.removeEventListener("change", change);
  };
};
const narrowNow = () => window.matchMedia(NARROW).matches;
const notOnServer = () => false;

/** Whether the window is narrow now (under the lg breakpoint), followed as it changes; never on the server. */
export const useNarrowWindow = (): boolean =>
  useSyncExternalStore(watch, narrowNow, notOnServer);

/**
 * Closes a sheet of the narrow window as the window widens past it: `close` runs then, while
 * `open()` says the sheet is open. Pass the sheet's own setter, so a page that keeps the state
 * hears the close.
 */
export const useClosesWhenWide = (
  open: () => boolean,
  close: () => void
): void => {
  const leave = useEffectEvent((event: MediaQueryListEvent) => {
    if (!event.matches && open()) {
      close();
    }
  });
  useEffect(() => {
    const query = window.matchMedia(NARROW);
    query.addEventListener("change", leave);
    return () => {
      query.removeEventListener("change", leave);
    };
  }, []);
};
