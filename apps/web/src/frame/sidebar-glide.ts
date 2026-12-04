import { useSidebar } from "@grasp-os/ui/components/sidebar";
import { createContext, use, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { motion } from "./motion.stylex.ts";

// How the sidebar folds on a wide window: the sidebar stays still underneath
// and the page's card glides over it, flat, with no shadow or light of its
// own; it glides back to show it. (A narrow window keeps Damsko's sheet.)
//
// The glide moves the card's start edge, its width following it frame by
// frame, so what is centred on the page glides with it and nothing snaps
// when it lands; the sidebar's content fades and drifts as the card covers
// it. Under reduced motion it is at once.

// How far the sidebar's content drifts as it fades, and how far into the
// card's move it starts to come back. Damsko has no token for either.
const DRIFT = "8px";
const LAG = 0.15;

const foldedIn = (key: string) => {
  try {
    return localStorage.getItem(key) === "false";
  } catch {
    return false;
  }
};

const keep = (key: string, folded: boolean) => {
  try {
    localStorage.setItem(key, String(!folded));
  } catch {
    // Storage refused (a private window, a full disk): the choice lasts the page.
  }
};

/**
 * Whether the card lies over the sidebar. Damsko's own state says
 * "expanded" throughout, as the sidebar stays open underneath, so a page
 * that offers the fold where the sidebar is away (one with no page bar,
 * such as the chat's start) reads this instead. Given by the frame
 * (app-frame.tsx).
 */
export const Folded = createContext(false);

/** Whether the sidebar is folded away under the card. */
export const useFolded = (): boolean => use(Folded);

/**
 * Keeps the covered sidebar out of reach (inert) while the card lies over
 * it. Damsko draws the sidebar again when the window crosses to a phone's
 * width and back, so it is set again then too. Called inside Damsko's
 * SidebarProvider.
 *
 * Damsko's fold buttons say the sidebar is open (`aria-expanded`), as it
 * stays open underneath, so the ones outside it (the page bar's, which a
 * page draws when it opens) are told it is folded, and open again once it
 * is shown. The one in the sidebar is out of reach while folded.
 */
export const useCovered = (folded: boolean) => {
  const { isMobile } = useSidebar();
  useEffect(() => {
    const sidebar = document.querySelector<HTMLElement>(
      '[data-slot="sidebar-container"]'
    );
    if (sidebar !== null) {
      sidebar.inert = folded && !isMobile;
    }
    const expanded = String(!folded);
    const tell = () => {
      for (const each of document.querySelectorAll<HTMLElement>(
        '[data-sidebar="trigger"]'
      )) {
        if (
          sidebar?.contains(each) !== true &&
          each.getAttribute("aria-expanded") !== expanded
        ) {
          each.setAttribute("aria-expanded", expanded);
        }
      }
    };
    // A page opened while folded draws its bar's button saying "open".
    const pages = new MutationObserver(tell);
    if (!isMobile) {
      tell();
      if (folded) {
        pages.observe(document.body, { childList: true, subtree: true });
      }
    }
    return () => {
      pages.disconnect();
    };
  }, [folded, isMobile]);
};

/**
 * Where focus goes once the sidebar is folded or shown, when it stood where
 * the change takes it away: folding covers the sidebar, showing it hides the
 * page bar's fold button. It goes to the fold button that stays in reach.
 */
const keepFocus = (sidebar: HTMLElement | null, folding: boolean) => {
  const from = document.activeElement;
  const lost =
    from instanceof HTMLElement &&
    (folding
      ? sidebar?.contains(from) === true
      : from.matches('[data-sidebar="trigger"]') &&
        sidebar?.contains(from) !== true);
  return () => {
    if (!lost) {
      return;
    }
    const triggers = [
      ...document.querySelectorAll<HTMLElement>('[data-sidebar="trigger"]'),
    ];
    triggers
      .find((each) => (sidebar?.contains(each) === true) !== folding)
      ?.focus();
  };
};

/**
 * Whether the card lies over the sidebar, and the toggle that moves it there
 * and back. The choice is kept under `key`, as Damsko keeps whether the
 * sidebar is open ("false" is folded). The sidebar is out of reach while
 * covered (`useCovered`).
 */
export const useGlide = (key: string) => {
  const [folded, setFolded] = useState(() => foldedIn(key));
  // The glide under way: a press during it turns the card back from
  // where it stands, rather than being lost.
  const gliding = useRef<Animation | null>(null);
  const faded = useRef<Animation[]>([]);

  const toggle = () => {
    const next = !folded;
    // After Damsko's own write under the same key, which follows the
    // sidebar it keeps open underneath.
    keep(key, next);
    const card = document.querySelector<HTMLElement>(
      '[data-slot="sidebar-inset"]'
    );
    // What moves: the card, or the room it shares with the chat's panels.
    const mover =
      document.querySelector<HTMLElement>('[data-slot="app-shell-column"]')
        ?.parentElement ?? card;
    const sidebar = document.querySelector<HTMLElement>(
      '[data-slot="sidebar-container"]'
    );
    const still =
      card === null ||
      mover === null ||
      sidebar === null ||
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const refocus = keepFocus(sidebar, next);
    if (still) {
      gliding.current?.cancel();
      flushSync(() => {
        setFolded(next);
      });
      refocus();
      return;
    }
    const time = Number(motion.drawer.replace(/ms$/u, ""));
    const fade = Number(motion.fade.replace(/ms$/u, ""));
    // Where the card's start stands now, and where it stands once moved:
    // the margin goes from one to the other, a frame at a time, so the
    // page's width follows the card and what is centred on it glides with
    // it, with nothing left to snap into place when it lands.
    const from = getComputedStyle(mover).marginInlineStart;
    flushSync(() => {
      setFolded(next);
    });
    refocus();
    gliding.current?.cancel();
    const to = getComputedStyle(mover).marginInlineStart;
    if (from === to) {
      return;
    }
    gliding.current = mover.animate(
      [{ marginInlineStart: from }, { marginInlineStart: to }],
      { duration: time, easing: motion.easeDrawer }
    );
    // The sidebar's own content fades and drifts a little to the start as the
    // card covers it, done well before the card lands; it comes back a touch
    // after the card starts to leave. Its ground stays still.
    const content = [
      ...sidebar.querySelectorAll<HTMLElement>(
        '[data-slot="sidebar-header"], [data-slot="sidebar-levels"], [data-slot="sidebar-footer"]'
      ),
    ];
    for (const each of faded.current) {
      each.cancel();
    }
    const shown = { opacity: 1, transform: "translateX(0)" };
    const gone = { opacity: 0, transform: `translateX(-${DRIFT})` };
    faded.current = content.map((each) =>
      each.animate(
        next ? [shown, gone] : [gone, shown],
        next
          ? { duration: fade, easing: motion.easeOut, fill: "forwards" }
          : {
              duration: fade,
              delay: time * LAG,
              easing: motion.easeOut,
              fill: "backwards",
            }
      )
    );
  };

  return { folded, toggle };
};
