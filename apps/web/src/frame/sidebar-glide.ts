import { duration, shadow } from "@grasp-os/ui/lib/tokens.stylex";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

// The sidebar's motion (concept/workflow-canvas only), two to compare:
// `push`, Damsko's own (the sidebar slides away and the page widens), and
// `glide`, where the sidebar stays still underneath and the page's card, a
// sheet with its soft shadow, glides over it to fold it and back to show
// it. `?sidebar=glide` or `?sidebar=push` chooses, kept in this browser;
// glide unless asked.
//
// Glide moves the card by transform only (the compositor's), so nothing in
// it reflows while it moves: folding, the card takes its wide place at once
// and starts where it stood, its far edge past the window, then glides
// home; opening, it glides over in its wide place and takes its narrow
// place once it lands. Under reduced motion it is at once.

/** How the sidebar folds. */
export type SidebarMotion = "glide" | "push";

const motionKey = "grasp.concept.sidebar-motion";
const foldedKey = "grasp.concept.sidebar-folded";

const read = (key: string): string | null => {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
};

const write = (key: string, value: string) => {
  try {
    localStorage.setItem(key, value);
  } catch {
    // Not kept: the choice holds for this page only.
  }
};

/** A Damsko token's value now, read from the document (`var(--name)` → its value). */
const tokenValue = (token: string): string =>
  getComputedStyle(document.documentElement)
    .getPropertyValue(token.slice("var(".length, -")".length))
    .trim();

/** The motion this browser compares: from the address, else as kept, else glide. */
const chosenMotion = (): SidebarMotion => {
  const asked = new URLSearchParams(window.location.search).get("sidebar");
  if (asked === "glide" || asked === "push") {
    write(motionKey, asked);
    return asked;
  }
  return read(motionKey) === "push" ? "push" : "glide";
};

let motionNow: SidebarMotion | undefined;

/** The motion, chosen once per page load. */
export const useSidebarMotion = (): SidebarMotion => {
  motionNow ??= chosenMotion();
  return motionNow;
};

/**
 * Glide: whether the card lies over the sidebar, and the toggle that moves
 * it there and back. The sidebar is out of reach (inert) while covered.
 */
export const useGlide = (on: boolean) => {
  const [folded, setFolded] = useState(() => on && read(foldedKey) === "true");
  const moving = useRef(false);

  useEffect(() => {
    const sidebar = document.querySelector<HTMLElement>(
      '[data-slot="sidebar-container"]'
    );
    if (sidebar !== null) {
      sidebar.inert = on && folded;
    }
  }, [on, folded]);

  const toggle = () => {
    if (moving.current) {
      return;
    }
    const next = !folded;
    write(foldedKey, String(next));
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
    if (still) {
      setFolded(next);
      return;
    }
    const { width } = sidebar.getBoundingClientRect();
    const timing = {
      duration: Number(
        tokenValue(next ? duration.close : duration.open).replace(/ms$/u, "")
      ),
      easing: tokenValue(duration.ease),
    };
    moving.current = true;
    // The card carries Damsko's soft shadow while it moves, a sheet over
    // the sidebar.
    const lift = (fill: FillMode) =>
      card.animate([{ boxShadow: shadow.lg }, { boxShadow: shadow.lg }], {
        ...timing,
        fill,
      });
    if (next) {
      // Wide at once, where it stood; then home over the sidebar.
      flushSync(() => {
        setFolded(true);
      });
      lift("none");
      const glide = mover.animate(
        [
          { transform: `translateX(${width}px)` },
          { transform: "translateX(0)" },
        ],
        timing
      );
      glide.onfinish = () => {
        moving.current = false;
      };
      return;
    }
    // Over in its wide place; narrow once it lands.
    const shadowed = lift("forwards");
    const glide = mover.animate(
      [{ transform: "translateX(0)" }, { transform: `translateX(${width}px)` }],
      { ...timing, fill: "forwards" }
    );
    glide.onfinish = () => {
      flushSync(() => {
        setFolded(false);
      });
      glide.cancel();
      shadowed.cancel();
      moving.current = false;
    };
  };

  return { folded: on && folded, toggle };
};
