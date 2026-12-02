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
// Glide moves the card's start edge, its width following it frame by frame,
// so what is centred on the page glides with it and nothing snaps when it
// lands; the sidebar's content fades and drifts as the card covers it.
// Under reduced motion it is at once.

// How far the sidebar's content drifts as it fades, and how much of the
// card's time its fade takes. Damsko has no token for either.
const DRIFT = "8px";
const AHEAD = 0.7;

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
  const faded = useRef<Animation[]>([]);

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
    // One time and one curve both ways: Damsko's open, eased in and out, so it starts and lands softly.
    const time = Number(tokenValue(duration.open).replace(/ms$/u, ""));
    const easing = tokenValue(duration.easeInOut);
    // Where the card's start stands now, and where it stands once moved:
    // the margin goes from one to the other, a frame at a time, so the
    // page's width follows the card and what is centred on it glides with
    // it, with nothing left to snap into place when it lands.
    const from = getComputedStyle(mover).marginInlineStart;
    flushSync(() => {
      setFolded(next);
    });
    const to = getComputedStyle(mover).marginInlineStart;
    if (from === to) {
      return;
    }
    moving.current = true;
    const glide = mover.animate(
      [{ marginInlineStart: from }, { marginInlineStart: to }],
      { duration: time, easing }
    );
    // The card is a sheet over the sidebar while it moves: Damsko's soft shadow.
    card.animate([{ boxShadow: shadow.lg }, { boxShadow: shadow.lg }], {
      duration: time,
    });
    // The sidebar's own content fades and drifts a little to the start as the
    // card covers it, a touch ahead of it; it comes back a touch after the
    // card starts to leave. Its ground stays still.
    const content = [
      ...sidebar.querySelectorAll<HTMLElement>(
        '[data-slot="sidebar-header"], [data-slot="sidebar-levels"], [data-slot="sidebar-footer"]'
      ),
    ];
    for (const each of faded.current) {
      each.cancel();
    }
    faded.current = content.map((each) =>
      each.animate(
        next
          ? [
              { opacity: 1, transform: "translateX(0)" },
              { opacity: 0, transform: `translateX(-${DRIFT})` },
            ]
          : [
              { opacity: 0, transform: `translateX(-${DRIFT})` },
              { opacity: 1, transform: "translateX(0)" },
            ],
        next
          ? { duration: time * AHEAD, easing, fill: "forwards" }
          : {
              duration: time * AHEAD,
              delay: time * (1 - AHEAD),
              easing,
              fill: "backwards",
            }
      )
    );
    glide.onfinish = () => {
      moving.current = false;
    };
  };

  return { folded: on && folded, toggle };
};
